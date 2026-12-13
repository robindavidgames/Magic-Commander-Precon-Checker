#!/usr/bin/env python3
"""
MTG Commander Precon Completion & Cost Ranker
---------------------------------------------
Compares a user's Magic: The Gathering collection CSV against all official
Commander preconstructed decks from MTGJSON and prices missing cards using
Scryfall's "Default Cards" bulk data.

Ranks all Commander precons from lowest to highest estimated cost to complete,
prints the top 15 matches to the terminal, and exports the full ranked list
(with exact missing cards and individual prices) to `precon_matches.csv`.

Dependencies:
    pip install requests
"""

import csv
import gzip
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import requests


# ==============================================================================
# CONFIGURATION — Adjust these settings to match your collection CSV & needs
# ==============================================================================

# Input/output file paths
COLLECTION_CSV_PATH = Path("collection.csv")
OUTPUT_CSV_PATH = Path("precon_matches.csv")

# Column names in your collection.csv export.
# Examples from popular apps:
#   - ManaBox:      "Name", "Quantity"
#   - Moxfield:     "Name", "Count"
#   - DragonShield: "Card Name", "Quantity"
#   - Archidekt:    "Name", "Quantity"
CSV_CARD_NAME_COLUMN = "Name"
CSV_QUANTITY_COLUMN = "Quantity"

# Currency for Scryfall pricing: "usd" or "eur"
PRICE_CURRENCY = "usd"

# Local cache settings
CACHE_DIR = Path("cache")
DECK_CACHE_DIR = CACHE_DIR / "decks"
DECK_LIST_CACHE_PATH = CACHE_DIR / "DeckList.json"
SCRYFALL_BULK_META_URL = "https://api.scryfall.com/bulk-data"
MTGJSON_DECK_LIST_URL = "https://mtgjson.com/api/v5/DeckList.json"
MTGJSON_DECK_BASE_URL = "https://mtgjson.com/api/v5/decks"

# Refresh cached DeckList.json and Scryfall bulk data after this many days.
# Individual precon JSON files rarely change and stay cached indefinitely
# unless deleted manually.
CACHE_MAX_AGE_DAYS = 7

# Scryfall requires a descriptive User-Agent header and >= 50-100ms between calls.
USER_AGENT = "MTGCommanderPreconMatcher/1.0 (https://github.com/local-user/precon-matcher)"
REQUEST_DELAY_SECONDS = 0.12  # ~8 requests/sec max to stay safely under limits
REQUEST_TIMEOUT_SECONDS = 60

# Deck type filter in MTGJSON DeckList.json
TARGET_DECK_TYPE = "Commander Deck"

# Basic lands excluded from missing-card & completion calculations
BASIC_LANDS = {
    "plains",
    "island",
    "swamp",
    "mountain",
    "forest",
    "wastes",
}

# Number of top results to display in the terminal summary
TOP_N_RESULTS = 15


# ==============================================================================
# HTTP & CACHING HELPERS
# ==============================================================================

_last_request_timestamp = 0.0


def rate_limited_get(
    session: requests.Session,
    url: str,
    stream: bool = False,
) -> requests.Response:
    """
    Perform an HTTP GET request while enforcing a minimum delay between calls
    and attaching required API headers.
    """
    global _last_request_timestamp

    elapsed = time.monotonic() - _last_request_timestamp
    if elapsed < REQUEST_DELAY_SECONDS:
        time.sleep(REQUEST_DELAY_SECONDS - elapsed)

    response = session.get(url, stream=stream, timeout=REQUEST_TIMEOUT_SECONDS)
    _last_request_timestamp = time.monotonic()
    response.raise_for_status()
    return response


def is_cache_fresh(path: Path, max_age_days: int = CACHE_MAX_AGE_DAYS) -> bool:
    """Return True if a cached file exists and is newer than max_age_days."""
    if not path.exists() or path.stat().st_size == 0:
        return False
    age_seconds = time.time() - path.stat().st_mtime
    return age_seconds < (max_age_days * 86400)


# ==============================================================================
# CARD NAME NORMALIZATION
# ==============================================================================

def normalize_card_name(name: str) -> str:
    """
    Normalize a card name for reliable cross-platform matching:
      - Ignore everything from '//' onward (handles DFCs, split, and MDFC cards)
      - Strip surrounding whitespace
      - Convert to lowercase

    Example:
        "Delver of Secrets // Insectile Aberration" -> "delver of secrets"
    """
    if not name:
        return ""
    front_face = name.split("//", 1)[0]
    return front_face.strip().lower()


# ==============================================================================
# COLLECTION CSV LOADER
# ==============================================================================

def load_collection(csv_path: Path) -> Dict[str, int]:
    """
    Read the user's collection CSV and return a dictionary mapping:
        normalized_card_name -> total_owned_quantity

    Set codes, collector numbers, and foil statuses are ignored; multiple rows
    for the same card name are summed together.
    """
    if not csv_path.exists():
        raise FileNotFoundError(
            f"Collection file '{csv_path}' not found. "
            "Place your collection.csv in the script directory or update COLLECTION_CSV_PATH."
        )

    inventory: Dict[str, int] = {}

    # utf-8-sig handles UTF-8 files with or without a BOM (common in Excel/app exports)
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError(f"'{csv_path}' appears to be empty or missing a header row.")

        # Validate configured column names with a helpful error message
        missing_cols = [
            col for col in (CSV_CARD_NAME_COLUMN, CSV_QUANTITY_COLUMN)
            if col not in reader.fieldnames
        ]
        if missing_cols:
            raise KeyError(
                f"Missing expected column(s) {missing_cols} in '{csv_path}'. "
                f"Available columns: {reader.fieldnames}. "
                "Update CSV_CARD_NAME_COLUMN / CSV_QUANTITY_COLUMN at the top of the script."
            )

        for row_num, row in enumerate(reader, start=2):
            raw_name = (row.get(CSV_CARD_NAME_COLUMN) or "").strip()
            raw_qty = (row.get(CSV_QUANTITY_COLUMN) or "").strip()

            if not raw_name:
                continue

            try:
                qty = int(float(raw_qty)) if raw_qty else 0
            except ValueError:
                print(
                    f"Warning: Skipping row {row_num} ('{raw_name}') due to invalid quantity '{raw_qty}'."
                )
                continue

            if qty <= 0:
                continue

            norm_name = normalize_card_name(raw_name)
            if norm_name:
                inventory[norm_name] = inventory.get(norm_name, 0) + qty

    return inventory


# ==============================================================================
# MTGJSON PRECON FETCHING & CACHING
# ==============================================================================

def fetch_commander_deck_list(session: requests.Session) -> List[Dict[str, Any]]:
    """
    Fetch MTGJSON's DeckList.json (using cache if fresh) and return only entries
    matching TARGET_DECK_TYPE ("Commander Deck").
    """
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    if is_cache_fresh(DECK_LIST_CACHE_PATH):
        with DECK_LIST_CACHE_PATH.open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
    else:
        print("Fetching deck list from MTGJSON...")
        resp = rate_limited_get(session, MTGJSON_DECK_LIST_URL)
        payload = resp.json()
        with DECK_LIST_CACHE_PATH.open("w", encoding="utf-8") as handle:
            json.dump(payload, handle)

    all_decks = payload.get("data", [])
    commander_decks = [
        deck for deck in all_decks
        if deck.get("type") == TARGET_DECK_TYPE and deck.get("fileName")
    ]
    return commander_decks


def fetch_deck_data(session: requests.Session, file_name: str) -> Dict[str, Any]:
    """
    Load an individual MTGJSON deck file from local cache, or download it from
    https://mtgjson.com/api/v5/decks/{fileName}.json and cache it.
    """
    DECK_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    local_path = DECK_CACHE_DIR / f"{file_name}.json"

    if local_path.exists() and local_path.stat().st_size > 0:
        with local_path.open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
        return payload.get("data", payload)

    encoded_name = quote(file_name, safe="")
    url = f"{MTGJSON_DECK_BASE_URL}/{encoded_name}.json"
    resp = rate_limited_get(session, url)
    payload = resp.json()

    with local_path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle)

    return payload.get("data", payload)


# ==============================================================================
# SCRYFALL BULK PRICE LOADING & CACHING
# ==============================================================================

def find_cached_scryfall_bulk_file() -> Optional[Path]:
    """Locate a fresh cached Scryfall Default Cards file (.jsonl.gz or .json)."""
    for candidate_name in (
        "scryfall_default_cards.jsonl.gz",
        "scryfall_default_cards.json",
    ):
        candidate = CACHE_DIR / candidate_name
        if is_cache_fresh(candidate):
            return candidate
    return None


def download_scryfall_default_cards(session: requests.Session) -> Path:
    """
    Query Scryfall's /bulk-data endpoint for 'default_cards', download the
    bulk file (supporting both .jsonl.gz and .json formats), and cache locally.
    """
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    cached = find_cached_scryfall_bulk_file()
    if cached is not None:
        print(f"Using cached Scryfall bulk data: {cached}")
        return cached

    print("Fetching Scryfall bulk-data metadata...")
    meta_resp = rate_limited_get(session, SCRYFALL_BULK_META_URL)
    bulk_items = meta_resp.json().get("data", [])

    default_cards_meta = next(
        (item for item in bulk_items if item.get("type") == "default_cards"),
        None,
    )
    if not default_cards_meta:
        raise RuntimeError("Could not find 'default_cards' entry in Scryfall bulk-data response.")

    # Scryfall serves gzipped JSON Lines (jsonl_download_uri), with download_uri as legacy fallback
    download_uri = (
        default_cards_meta.get("jsonl_download_uri")
        or default_cards_meta.get("download_uri")
    )
    if not download_uri:
        raise RuntimeError("Scryfall 'default_cards' entry did not contain a download URL.")

    is_gzipped_jsonl = download_uri.endswith(".jsonl.gz") or ".jsonl.gz" in download_uri
    target_filename = (
        "scryfall_default_cards.jsonl.gz"
        if is_gzipped_jsonl
        else "scryfall_default_cards.json"
    )
    target_path = CACHE_DIR / target_filename
    temp_path = CACHE_DIR / f"{target_filename}.tmp"

    print(f"Downloading Scryfall Default Cards bulk data (this may take a moment)...")
    with rate_limited_get(session, download_uri, stream=True) as resp:
        with temp_path.open("wb") as out_file:
            for chunk in resp.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    out_file.write(chunk)

    os.replace(temp_path, target_path)
    print(f"Cached Scryfall bulk data to {target_path}")
    return target_path


def build_price_lookup_map(bulk_file_path: Path, currency: str = "usd") -> Dict[str, float]:
    """
    Parse the Scryfall Default Cards bulk file and return a lookup map of:
        normalized_card_name -> lowest non-foil/standard price in `currency`.

    Supports both Scryfall's gzipped JSON Lines (.jsonl.gz) and plain JSON (.json).
    """
    currency_key = currency.lower()
    if currency_key not in {"usd", "eur"}:
        raise ValueError(f"Unsupported PRICE_CURRENCY '{currency}'. Choose 'usd' or 'eur'.")

    price_map: Dict[str, float] = {}
    ignored_layouts = {"token", "double_faced_token", "emblem", "art_series"}

    def process_card(card: Dict[str, Any]) -> None:
        # Skip digital-only cards and non-playable inserts/tokens
        if card.get("digital", False):
            return
        if card.get("layout") in ignored_layouts:
            return

        # Only consider printings that have a non-foil/standard printing price
        finishes = card.get("finishes")
        if finishes is not None and "nonfoil" not in finishes:
            return

        raw_price = (card.get("prices") or {}).get(currency_key)
        if raw_price is None:
            return

        try:
            price = float(raw_price)
        except (TypeError, ValueError):
            return

        norm_name = normalize_card_name(card.get("name", ""))
        if not norm_name:
            return

        existing = price_map.get(norm_name)
        if existing is None or price < existing:
            price_map[norm_name] = price

    print(f"Building lowest non-foil {currency_key.upper()} price lookup map...")
    if bulk_file_path.name.endswith(".jsonl.gz"):
        with gzip.open(bulk_file_path, "rt", encoding="utf-8") as gz_file:
            for line in gz_file:
                line = line.strip()
                if not line:
                    continue
                process_card(json.loads(line))
    else:
        with bulk_file_path.open("r", encoding="utf-8") as json_file:
            cards = json.load(json_file)
            for card in cards:
                process_card(card)

    return price_map


# ==============================================================================
# DECK EVALUATION & RANKING
# ==============================================================================

def evaluate_precon(
    deck_meta: Dict[str, Any],
    deck_data: Dict[str, Any],
    collection: Dict[str, int],
    price_map: Dict[str, float],
) -> Dict[str, Any]:
    """
    Compare a single Commander precon's commander + mainBoard cards against
    the user's collection and calculate completion stats and missing card cost.
    """
    combined_cards = (deck_data.get("commander") or []) + (deck_data.get("mainBoard") or [])

    # Aggregate required quantities by normalized card name (excluding basic lands)
    required_counts: Dict[str, int] = {}
    display_names: Dict[str, str] = {}

    for card in combined_cards:
        raw_name = card.get("name", "")
        norm_name = normalize_card_name(raw_name)
        if not norm_name or norm_name in BASIC_LANDS:
            continue

        count = int(card.get("count", 1) or 1)
        required_counts[norm_name] = required_counts.get(norm_name, 0) + count
        display_names.setdefault(norm_name, raw_name)

    total_required = sum(required_counts.values())
    total_owned = 0
    total_missing_cost = 0.0
    missing_cards: List[Tuple[str, int, Optional[float]]] = []

    for norm_name, req_qty in required_counts.items():
        owned_qty = collection.get(norm_name, 0)
        matched_qty = min(req_qty, owned_qty)
        total_owned += matched_qty

        missing_qty = req_qty - matched_qty
        if missing_qty > 0:
            unit_price = price_map.get(norm_name)
            if unit_price is not None:
                total_missing_cost += unit_price * missing_qty
            missing_cards.append((display_names[norm_name], missing_qty, unit_price))

    completion_pct = (total_owned / total_required * 100.0) if total_required > 0 else 100.0

    # Sort missing cards from most expensive to least expensive for readability
    missing_cards.sort(key=lambda item: (item[2] is None, -(item[2] or 0.0), item[0]))

    return {
        "name": deck_meta.get("name") or deck_data.get("name", "Unknown Precon"),
        "code": deck_meta.get("code") or deck_data.get("code", ""),
        "release_date": deck_meta.get("releaseDate") or deck_data.get("releaseDate", "Unknown"),
        "owned_count": total_owned,
        "required_count": total_required,
        "missing_count": total_required - total_owned,
        "completion_pct": completion_pct,
        "missing_cost": round(total_missing_cost, 2),
        "missing_cards": missing_cards,
    }


def format_missing_cards_column(
    missing_cards: List[Tuple[str, int, Optional[float]]],
    currency_symbol: str,
) -> str:
    """Format exact missing cards and their individual prices for CSV export."""
    if not missing_cards:
        return "None (100% Complete)"

    parts: List[str] = []
    for card_name, qty, unit_price in missing_cards:
        price_str = f"{currency_symbol}{unit_price:.2f}" if unit_price is not None else "N/A"
        if qty > 1:
            parts.append(f"{qty}x {card_name} ({price_str} each)")
        else:
            parts.append(f"{card_name} ({price_str})")
    return "; ".join(parts)


# ==============================================================================
# OUTPUT (TERMINAL & CSV)
# ==============================================================================

def print_top_results(
    ranked_results: List[Dict[str, Any]],
    currency_symbol: str,
    top_n: int = TOP_N_RESULTS,
) -> None:
    """Print the top N lowest-cost precons in a clean terminal table."""
    top_results = ranked_results[:top_n]
    if not top_results:
        print("No Commander precons found to display.")
        return

    print()
    print(f"Top {len(top_results)} Commander Precons Ranked by Lowest Cost to Complete")
    print("=" * 105)
    header = (
        f"{'Rank':<5} | {'Precon Name':<40} | {'Released':<10} | "
        f"{'Completion':<22} | {'Missing Cost':>12}"
    )
    print(header)
    print("-" * 105)

    for rank, entry in enumerate(top_results, start=1):
        name = entry["name"]
        if len(name) > 39:
            name = name[:36] + "..."

        completion_str = (
            f"{entry['owned_count']}/{entry['required_count']} cards "
            f"- {entry['completion_pct']:.1f}%"
        )
        cost_str = f"{currency_symbol}{entry['missing_cost']:.2f}"

        print(
            f"{rank:<5} | {name:<40} | {entry['release_date']:<10} | "
            f"{completion_str:<22} | {cost_str:>12}"
        )

    print("=" * 105)
    print()


def export_results_csv(
    ranked_results: List[Dict[str, Any]],
    output_path: Path,
    currency: str,
    currency_symbol: str,
) -> None:
    """Export all ranked Commander precons and missing card breakdowns to CSV."""
    fieldnames = [
        "Rank",
        "Precon Name",
        "Set Code",
        "Release Date",
        "Non-Basic Cards Owned",
        "Non-Basic Cards Required",
        "Completion Percentage",
        "Missing Cards Count",
        f"Total Cost of Missing Cards ({currency.upper()})",
        "Missing Cards and Individual Prices",
    ]

    with output_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()

        for rank, entry in enumerate(ranked_results, start=1):
            missing_details = format_missing_cards_column(
                entry["missing_cards"], currency_symbol
            )
            writer.writerow(
                {
                    "Rank": rank,
                    "Precon Name": entry["name"],
                    "Set Code": entry["code"],
                    "Release Date": entry["release_date"],
                    "Non-Basic Cards Owned": entry["owned_count"],
                    "Non-Basic Cards Required": entry["required_count"],
                    "Completion Percentage": (
                        f"{entry['owned_count']}/{entry['required_count']} "
                        f"({entry['completion_pct']:.1f}%)"
                    ),
                    "Missing Cards Count": entry["missing_count"],
                    f"Total Cost of Missing Cards ({currency.upper()})": f"{entry['missing_cost']:.2f}",
                    "Missing Cards and Individual Prices": missing_details,
                }
            )


# ==============================================================================
# MAIN ENTRY POINT
# ==============================================================================

def main() -> None:
    currency = PRICE_CURRENCY.lower()
    currency_symbol = "€" if currency == "eur" else "$"

    # 1. Load user collection
    print(f"Loading collection from '{COLLECTION_CSV_PATH}'...")
    collection = load_collection(COLLECTION_CSV_PATH)
    unique_count = len(collection)
    total_cards = sum(collection.values())
    print(f"Loaded {total_cards} cards ({unique_count} unique normalized names).")

    # Configure shared HTTP session with Scryfall-compliant headers
    with requests.Session() as session:
        session.headers.update(
            {
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
            }
        )

        # 2. Fetch and cache Scryfall Default Cards bulk data & build price lookup
        bulk_file_path = download_scryfall_default_cards(session)
        price_map = build_price_lookup_map(bulk_file_path, currency=currency)
        print(f"Built price map for {len(price_map)} unique cards.")

        # 3. Fetch MTGJSON deck list and filter for Commander precons
        commander_decks = fetch_commander_deck_list(session)
        print(f"Found {len(commander_decks)} '{TARGET_DECK_TYPE}' precons in MTGJSON.")

        # 4. Download/load each precon JSON and evaluate completion & missing cost
        results: List[Dict[str, Any]] = []
        uncached_downloads = 0

        for idx, deck_meta in enumerate(commander_decks, start=1):
            file_name = deck_meta["fileName"]
            cache_file = DECK_CACHE_DIR / f"{file_name}.json"
            was_cached = cache_file.exists() and cache_file.stat().st_size > 0

            try:
                deck_data = fetch_deck_data(session, file_name)
                if not was_cached:
                    uncached_downloads += 1
                    if uncached_downloads % 25 == 0:
                        print(f"  Downloaded {idx}/{len(commander_decks)} precons...")
            except requests.RequestException as exc:
                print(f"Warning: Failed to fetch '{file_name}': {exc}")
                continue

            evaluation = evaluate_precon(deck_meta, deck_data, collection, price_map)
            results.append(evaluation)

    # 5. Sort by Lowest Cost to Complete (ascending), then highest completion %
    results.sort(
        key=lambda item: (
            item["missing_cost"],
            -item["completion_pct"],
            item["name"].lower(),
        )
    )

    # 6. Display top 15 results and export full CSV
    print_top_results(results, currency_symbol=currency_symbol, top_n=TOP_N_RESULTS)
    export_results_csv(
        results,
        output_path=OUTPUT_CSV_PATH,
        currency=currency,
        currency_symbol=currency_symbol,
    )
    print(f"Exported full ranked list ({len(results)} precons) to '{OUTPUT_CSV_PATH}'.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nAborted by user.")
        sys.exit(1)
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
