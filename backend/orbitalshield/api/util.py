import numpy as np


def nanlist(arr, decimals: int | None = None):
    """numpy array → nested list with NaN/inf replaced by None (JSON-safe)."""
    a = np.asarray(arr, dtype=float)
    if decimals is not None:
        a = np.round(a, decimals)
    obj = a.astype(object)
    obj[~np.isfinite(a)] = None
    return obj.tolist()
