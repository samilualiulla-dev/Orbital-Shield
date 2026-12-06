"""TLE / OMM / SATCAT / CDM parsing and validation."""
import json

from orbitalshield.ingestion.parsers import (parse_cdm_kvn, parse_omm_csv, parse_omm_json, parse_satcat, parse_tle,
                                             sniff_and_parse, tle_checksum, validate_omm)

ISS_L1 = "1 25544U 98067A   20194.88612269 -.00002218  00000-0 -31515-4 0  9992"
ISS_L2 = "2 25544  51.6461 221.2784 0001413  89.1723 280.4612 15.49507896236008"

OMM = {"OBJECT_NAME": "ISS (ZARYA)", "OBJECT_ID": "1998-067A", "EPOCH": "2020-07-12T21:16:01.000416",
       "MEAN_MOTION": 15.49507896, "ECCENTRICITY": 0.0001413, "INCLINATION": 51.6461, "RA_OF_ASC_NODE": 221.2784,
       "ARG_OF_PERICENTER": 89.1723, "MEAN_ANOMALY": 280.4612, "EPHEMERIS_TYPE": 0, "CLASSIFICATION_TYPE": "U",
       "NORAD_CAT_ID": 25544, "ELEMENT_SET_NO": 999, "REV_AT_EPOCH": 23600, "BSTAR": -3.1515e-05,
       "MEAN_MOTION_DOT": -2.218e-05, "MEAN_MOTION_DDOT": 0}


def test_checksum_known_lines():
    assert tle_checksum(ISS_L1) == int(ISS_L1[68])
    assert tle_checksum(ISS_L2) == int(ISS_L2[68])


def test_parse_3le_with_name():
    recs, probs = parse_tle(f"ISS (ZARYA)\n{ISS_L1}\n{ISS_L2}\n")
    assert not probs and len(recs) == 1
    r = recs[0]
    assert r.name == "ISS (ZARYA)" and r.elements.norad_id == 25544
    assert abs(r.elements.inclination - 51.6461) < 1e-9
    assert r.object_id == "1998-067A"


def test_parse_tle_rejects_bad_checksum():
    bad = ISS_L2[:68] + str((int(ISS_L2[68]) + 1) % 10)
    recs, probs = parse_tle(f"{ISS_L1}\n{bad}\n")
    assert not recs and "checksum" in probs[0]


def test_parse_tle_reports_garbage_and_continues():
    recs, probs = parse_tle(f"garbage line\nmore garbage\n{ISS_L1}\n{ISS_L2}\n")
    assert len(recs) == 1 and len(probs) >= 1


def test_omm_json_and_csv_equivalent():
    recs_j, _ = parse_omm_json(json.dumps([OMM]))
    header = ",".join(OMM.keys())
    row = ",".join(str(v) for v in OMM.values())
    recs_c, _ = parse_omm_csv(header + "\n" + row + "\n")
    assert recs_j[0].elements == recs_c[0].elements


def test_omm_missing_field_is_reported():
    bad = dict(OMM)
    del bad["MEAN_MOTION"]
    recs, probs = parse_omm_json(json.dumps([bad, OMM]))
    assert len(recs) == 1 and "MEAN_MOTION" in probs[0]


def test_omm_out_of_range_values_rejected():
    for key, val in (("ECCENTRICITY", 1.2), ("INCLINATION", 190), ("MEAN_MOTION", -1)):
        bad = dict(OMM, **{key: val})
        try:
            validate_omm(bad)
            raise AssertionError(f"{key}={val} accepted")
        except ValueError:
            pass


def test_sgp4_xp_elements_rejected():
    try:
        validate_omm(dict(OMM, MEAN_ELEMENT_THEORY="SGP4-XP"))
        raise AssertionError("SGP4-XP accepted")
    except ValueError as exc:
        assert "SGP4" in str(exc)


def test_six_digit_catalog_number_supported():
    rec = validate_omm(dict(OMM, NORAD_CAT_ID=101234))
    assert rec.elements.norad_id == 101234
    from orbitalshield.core.sgp4_adapter import build_satrec
    build_satrec(rec.elements)  # must not raise


def test_epoch_without_fraction_and_with_z():
    r1 = validate_omm(dict(OMM, EPOCH="2020-07-12T21:16:01"))
    r2 = validate_omm(dict(OMM, EPOCH="2020-07-12T21:16:01.000000Z"))
    assert r1.elements.epoch == r2.elements.epoch


def test_sniff_formats():
    assert sniff_and_parse(json.dumps([OMM]))[2] == "omm-json"
    assert sniff_and_parse(f"{ISS_L1}\n{ISS_L2}")[2] == "tle"


def test_satcat_csv_type_mapping():
    text = ("OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OBJECT_TYPE,OPS_STATUS_CODE,OWNER,LAUNCH_DATE,LAUNCH_SITE,DECAY_DATE,"
            "PERIOD,INCLINATION,APOGEE,PERIGEE,RCS,DATA_STATUS_CODE,ORBIT_CENTER,ORBIT_TYPE\n"
            "ISS (ZARYA),1998-067A,25544,PAY,+,ISS,1998-11-20,TYMSC,,92.9,51.64,422,416,,,EA,ORB\n"
            "SL-16 R/B,1996-051B,24298,R/B,,CIS,1996-08-29,TYMSC,,100,71,800,780,8.5,,EA,ORB\n")
    rows, probs = parse_satcat(text)
    assert not probs
    assert rows[0].object_type == "PAYLOAD" and rows[0].ops_status == "+"
    assert rows[1].object_type == "ROCKET BODY" and rows[1].rcs_m2 == 8.5


CDM = """CCSDS_CDM_VERS = 1.0
CREATION_DATE = 2026-12-01T10:00:00.000
ORIGINATOR = TEST
MESSAGE_ID = TEST-1
TCA = 2026-12-02T12:00:00.000
MISS_DISTANCE = 120.0 [m]
RELATIVE_SPEED = 14000 [m/s]
COLLISION_PROBABILITY = 1.2e-5
COLLISION_PROBABILITY_METHOD = FOSTER-1992
OBJECT = OBJECT1
OBJECT_DESIGNATOR = 900001
OBJECT_NAME = A
REF_FRAME = ITRF
X = 6800.0 [km]
Y = 0.0 [km]
Z = 0.0 [km]
X_DOT = 0.0 [km/s]
Y_DOT = 7.6 [km/s]
Z_DOT = 0.0 [km/s]
CR_R = 100.0 [m**2]
CT_R = 0.0 [m**2]
CT_T = 10000.0 [m**2]
CN_R = 0.0 [m**2]
CN_T = 0.0 [m**2]
CN_N = 100.0 [m**2]
OBJECT = OBJECT2
OBJECT_DESIGNATOR = 900002
OBJECT_NAME = B
REF_FRAME = ITRF
X = 6800.12 [km]
Y = 0.0 [km]
Z = 0.0 [km]
X_DOT = 0.0 [km/s]
Y_DOT = 0.0 [km/s]
Z_DOT = 7.6 [km/s]
CR_R = 100.0 [m**2]
CT_R = 0.0 [m**2]
CT_T = 10000.0 [m**2]
CN_R = 0.0 [m**2]
CN_T = 0.0 [m**2]
CN_N = 100.0 [m**2]
"""


def test_cdm_parse():
    c = parse_cdm_kvn(CDM)
    assert c.miss_distance_m == 120.0 and c.collision_probability == 1.2e-5
    assert c.objects[0].cov_rtn_m2[1][1] == 10000.0 and c.objects[1].state_km[0] == 6800.12
