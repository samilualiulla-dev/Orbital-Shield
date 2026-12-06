"""Physical constants used across the orbital mechanics engine.

SGP4 is defined with WGS-72 constants, so anything derived from SGP4 mean
elements (semi-major axis, apogee/perigee altitude) uses WGS-72. Geodetic
conversion for display and analysis uses WGS-84, the frame of modern maps.
"""

# WGS-72 (SGP4 native)
WGS72_RE_KM = 6378.135
WGS72_MU_KM3_S2 = 398600.8

# WGS-84 (geodesy, numerical models in the Simulation Lab)
WGS84_A_KM = 6378.137
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)
MU_EARTH_KM3_S2 = 398600.4418
J2 = 1.08262668e-3

# Earth rotation rate (IERS conventions, rad/s), nominal LOD
OMEGA_EARTH_RAD_S = 7.292115146706979e-5

MIN_PER_DAY = 1440.0
SEC_PER_DAY = 86400.0
ARCSEC_TO_RAD = 4.84813681109536e-6

# Altitude regime boundaries (km). See core/elements.py for the full rules.
LEO_MAX_APOGEE_KM = 2000.0
GEO_ALTITUDE_KM = 35786.0
