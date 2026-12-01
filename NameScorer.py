
import uno
import math

def SCORE_NAMES(candidate_p2, target_y1, rank_q2):
    """
    Four-tier name scoring system.

    Tier 1: Shared normalized Latin letters.
    Tier 2: Remaining unmatched candidate letters.
    Tier 3: Korean Latin-letter rarity.
    Tier 4: Inverse American name popularity rank.

    Matching is one-to-one.
    Returns a score rounded to 9 decimal places.
    """

    if not candidate_p2 or not target_y1:
        return 0.0

    # Unpack UNO values
    p2_str = (
        str(candidate_p2[0])
        if isinstance(candidate_p2, tuple)
        else str(candidate_p2)
    )

    y1_str = (
        str(target_y1[0])
        if isinstance(target_y1, tuple)
        else str(target_y1)
    )

    # Validate popularity rank
    try:
        q2_val = (
            float(rank_q2[0])
            if isinstance(rank_q2, tuple)
            else float(rank_q2)
        )

        if not math.isfinite(q2_val) or q2_val < 0:
            q2_val = 999.0

    except (ValueError, TypeError, IndexError):
        q2_val = 999.0

    p2 = p2_str.strip().lower()
    y1 = y1_str.strip().lower()

    if not p2 or not y1:
        return 0.0

    # Korean Latin-letter equivalences
    variant_map = {
        'z': 'j',
        'v': 'b',
        'f': 'p',
        'q': 'k',
        'x': 's',
        'l': 'r'
    }

    translation = str.maketrans(variant_map)

    normalized_p2 = p2.translate(translation)
    normalized_y1 = y1.translate(translation)

    # One-to-one matching
    remaining = list(normalized_p2)
    matched_chars = []

    for char in normalized_y1:
        if char in remaining:
            remaining.remove(char)
            matched_chars.append(char)

    # Tier 1: Shared character count
    match_score = len(matched_chars)
    tier1 = float(match_score)

    # Tier 2: Remaining character efficiency
    remaining_o2 = len(remaining)

    tier2 = max(
        0.0,
        (10.0 - remaining_o2) / 100.0
    )

    # Tier 3: Korean Latin-letter rarity
    # Higher weight = rarer letter.
    # These are provisional weights, to be calibrated
    # against actual Korean romanized-name frequencies.

    rarity_map = {
        'a': 0.15,
        'b': 0.45,
        'c': 0.50,
        'd': 0.40,
        'e': 0.10,
        'p': 0.55,
        'g': 0.65,
        'h': 0.35,
        'i': 0.16,
        'j': 0.25,
        'k': 0.55,
        'r': 0.25,
        'm': 0.30,
        'n': 0.20,
        'o': 0.18,
        's': 0.25,
        't': 0.30,
        'u': 0.20,
        'w': 0.40,
        'y': 0.40
    }

    if matched_chars:
        rarity_total = sum(
            rarity_map.get(char, 0.10)
            for char in matched_chars
        )

        rarity_average = rarity_total / len(matched_chars)
    else:
        rarity_average = 0.0

    # Tier 3: Maximum contribution below 0.001
    tier3 = rarity_average / 1000.0

    # Tier 4: American name popularity
    # Lower popularity rank receives a higher score.

    tier4 = max(
        0.0,
        min(999.0, 1000.0 - q2_val)
    ) / 1000000000.0

    # Final composite score
    final_score = (
        tier1 +
        tier2 +
        tier3 +
        tier4
    )

    return round(final_score, 9)


g_exportedScripts = (SCORE_NAMES,)