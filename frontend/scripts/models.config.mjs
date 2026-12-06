/**
 * 3D model catalogue for OrbitalShield.
 *
 * Accuracy levels
 *   exact           verified model of the identified spacecraft (or of an identical spacecraft series)
 *   representative  model of the spacecraft family or class; details and generation may differ
 *   generic         generalised geometry used when nothing more specific is known
 *
 * Matching (see src/components/earth/models/resolve.ts)
 *   exact models need BOTH a NORAD number from `norad` AND a catalogue name matching `name`,
 *   so a wrong identifier can only lead to a less specific model, never to a false "exact" claim.
 *   Synthetic (demonstration) objects never receive exact or representative models.
 *
 * Sizes: `size_m` is the largest dimension in metres used for Scientific Scale when ESA DISCOS
 * has no dimensions for the object; null where no verified figure is available.
 */

const NASA = {
  name: 'NASA 3D Resources',
  url: 'https://github.com/nasa/NASA-3D-Resources',
  license: 'Free to use without copyright (NASA 3D Resources); NASA media usage guidelines apply — credit NASA, no endorsement implied. Repository metadata: NASA Open Source Agreement 1.3.',
};
const ORBITALSHIELD = {
  name: 'OrbitalShield (procedural geometry)',
  url: null,
  license: 'Part of OrbitalShield; built by scripts/build-models.mjs from public descriptions.',
};

export const NASA_MODELS = [
  { id: 'iss', name: 'International Space Station', file: 'International Space Station (ISS) (B)/International Space Station (ISS) (B).glb',
    far: 'International Space Station (ISS) (A)/International Space Station (ISS) (A).glb',
    family: 'station', accuracy: 'exact', size_m: 109,
    size_ref: 'NASA: 109 m (truss length)', drop_nodes: ['bendedtru', 'pCylinder'],
    // Source files use different axes; rotate so the truss is cross-track (+Z) and the pressurised
    // modules lie along the velocity vector (+X), as in the station's usual flight attitude.
    euler_deg: [0, 0, -90], far_euler_deg: [0, 90, 0],
    note: 'Station configuration as modelled by NASA; modules added later may be missing. Detached parts stored 30 m away from the station in the source file were removed.',
    match: { norad: [25544], name: '^ISS( \\(ZARYA\\))?$' } },
  { id: 'hubble', name: 'Hubble Space Telescope', file: 'Hubble Space Telescope (A)/Hubble Space Telescope (A).glb',
    family: 'science', accuracy: 'exact', size_m: 13.2, size_ref: 'NASA: 13.2 m long',
    match: { norad: [20580], name: '^HST$' } },
  { id: 'landsat-8', simplify_error: 0.01, name: 'Landsat 8', file: 'Landsat 8/Landsat 8.glb', family: 'earth-observation', accuracy: 'exact',
    match: { norad: [39084], name: '^LANDSAT[ -]?8$' } },
  { id: 'landsat-7', name: 'Landsat 7', file: 'Landsat 7/Landsat 7.glb', family: 'earth-observation', accuracy: 'exact',
    match: { norad: [25682], name: '^LANDSAT[ -]?7$' } },
  { id: 'aqua', name: 'Aqua', file: 'Aqua (A)/Aqua (A).glb', family: 'earth-observation', accuracy: 'exact',
    match: { norad: [27424], name: '^AQUA$' } },
  { id: 'aura', name: 'Aura', file: 'Aura (A)/Aura (A).glb', family: 'earth-observation', accuracy: 'exact',
    match: { norad: [28376], name: '^AURA$' } },
  { id: 'suomi-npp', name: 'Suomi NPP', file: 'Suomi National Polar-orbiting Partnership (Suomi NPP)/Suomi National Polar-orbiting Partnership (Suomi NPP).glb',
    family: 'earth-observation', accuracy: 'exact', match: { norad: [37849], name: '^(SUOMI )?NPP$' } },
  { id: 'gpm', simplify_error: 0.01, name: 'GPM Core Observatory', file: 'Global Precipitation Measurement/Global Precipitation Measurement.glb',
    family: 'earth-observation', accuracy: 'exact', match: { norad: [39574], name: '^GPM[- ]?CORE$' } },
  { id: 'icesat-2', simplify_error: 0.01, name: 'ICESat-2', file: 'Ice, Clouds, and Land Elevation Satellite-2 (ICESat-2) (A)/Ice, Clouds, and Land Elevation Satellite-2 (ICESat-2) (A).glb',
    family: 'earth-observation', accuracy: 'exact', match: { norad: [43613], name: '^ICESAT-?2$' } },
  { id: 'oco-2', name: 'OCO-2', file: 'Orbiting Carbon Observatory (OCO) 2/Orbiting Carbon Observatory (OCO) 2.glb',
    family: 'earth-observation', accuracy: 'exact', match: { norad: [40059], name: '^OCO[ -]?2$' } },
  { id: 'calipso', name: 'CALIPSO', file: 'Cloud-Aerosol Lidar and Infrared Pathfinder Satellite (CALIPSO)/Cloud-Aerosol Lidar and Infrared Pathfinder Satellite (CALIPSO).glb',
    family: 'earth-observation', accuracy: 'exact', match: { norad: [29108], name: '^CALIPSO$' } },
  { id: 'cloudsat', name: 'CloudSat', file: 'CloudSat (A)/CloudSat (A).glb', family: 'earth-observation', accuracy: 'exact',
    match: { norad: [29107], name: '^CLOUDSAT$' } },
  { id: 'sentinel-6', name: 'Sentinel-6 Michael Freilich', file: 'Jason Continuity of Service (Sentinel-6)/Jason Continuity of Service (Sentinel-6).glb',
    family: 'earth-observation', accuracy: 'exact', match: { norad: [46984], name: '^SENTINEL[- ]?6' } },
  { id: 'jason-2', name: 'OSTM / Jason-2', file: 'Ocean Surface Topography Mission (OSTM Jason-2)/Ocean Surface Topography Mission (OSTM Jason-2).glb',
    family: 'earth-observation', accuracy: 'exact', match: { norad: [33105], name: '^(OSTM/)?JASON[- ]?2$' } },
  { id: 'swift', name: 'Swift', file: 'Swift/Swift.glb', family: 'science', accuracy: 'exact',
    match: { norad: [28485], name: '^SWIFT$' } },
  { id: 'fermi', simplify_error: 0.01, name: 'Fermi', file: 'Fermi Gamma-ray Large Area Space Telescope/Fermi Gamma-ray Large Area Space Telescope.glb',
    family: 'science', accuracy: 'exact', match: { norad: [33053], name: '^(FERMI|GLAST)$' } },
  { id: 'chandra', name: 'Chandra X-ray Observatory', file: 'Chandra X-ray Observatory/Chandra X-ray Observatory.glb',
    family: 'science', accuracy: 'exact', match: { norad: [25867], name: '^(CXO|CHANDRA)' } },
  { id: 'tess', name: 'TESS', file: 'Transiting Exoplanet Survey Satellite (TESS) (A)/Transiting Exoplanet Survey Satellite (TESS) (A).glb',
    family: 'science', accuracy: 'exact', match: { norad: [43435], name: '^TESS$' } },
  { id: 'sdo', name: 'Solar Dynamics Observatory', file: 'Solar Dynamics Observatory/Solar Dynamics Observatory.glb',
    family: 'science', accuracy: 'exact', match: { norad: [36395], name: '^SDO$' } },
  { id: 'cygnss', name: 'CYGNSS observatory', file: 'Cyclone Global Navigation Satellite System (CYGNSS)/Cyclone Global Navigation Satellite System (CYGNSS).glb',
    family: 'earth-observation', accuracy: 'exact', note: 'The eight CYGNSS observatories are identical.',
    match: { norad: [41884, 41885, 41886, 41887, 41888, 41889, 41890, 41891], name: '^CYGFM0[1-8]$' } },
  { id: 'poes', simplify_error: 0.01, name: 'POES (NOAA polar orbiter)', file: 'Polar Operational Environmental Satellite (POES)/Polar Operational Environmental Satellite (POES).glb',
    family: 'earth-observation', accuracy: 'representative',
    note: 'NASA model of the POES series; individual NOAA satellites differ in instruments and details.',
    match: { norad: [25338, 28654, 33591], name: '^NOAA[ -]?(15|18|19)$' } },
  { id: 'goes', name: 'GOES (geostationary weather satellite)', file: 'Geostationary Operational Environmental Satellites/Geostationary Operational Environmental Satellites.glb',
    family: 'earth-observation', accuracy: 'representative',
    note: 'NASA model of a GOES spacecraft; the series it depicts is not stated by the source.',
    match: { norad: [41866, 43226, 51850, 60133], name: '^GOES[ -]?1[6-9]$' } },
  { id: 'ssl-1300', name: 'Geostationary communications satellite (SSL 1300 bus)', file: 'Space Systems Loral (SSL-1300)/Space Systems Loral (SSL-1300).glb',
    family: 'geo-comms', accuracy: 'generic',
    note: 'Geometry of a common commercial GEO bus, used for geostationary payloads without a specific model. Not this spacecraft.',
    match: {} },
  { id: 'cubesat-1u', name: 'CubeSat (1U)', file: 'CubeSat - 1 RU Generic/CubeSat - 1 RU Generic.glb', family: 'cubesat', accuracy: 'generic',
    size_m: null, note: 'Generic CubeSat geometry, chosen from ESA DISCOS dimensions.', match: {} },
  { id: 'cubesat-2u', name: 'CubeSat (2U+)', file: 'CubeSat - 2 RU Generic/CubeSat - 2 RU Generic.glb', family: 'cubesat', accuracy: 'generic',
    size_m: null, note: 'Generic CubeSat geometry, chosen from ESA DISCOS dimensions.', match: {} },
].map((m) => ({ source: NASA, ...m }));

export const PROCEDURAL_MODELS = [
  { id: 'starlink', name: 'Starlink satellite (flat-panel bus, single solar array)', builder: 'starlink', family: 'starlink',
    accuracy: 'representative', generation: 'not identified',
    note: 'Representative of the Starlink v1.x configuration: flat chassis with phased-array antennas facing Earth and a single solar array. Starlink generations differ (V2 Mini has two arrays); the generation of a catalogue object is not verified.',
    references: ['eoPortal, Starlink Satellite Constellation (flat-panel design, single solar array)',
      'Krebs (2023) via arXiv:2403.05150 — bus ~1.5 × 3 m, single array'],
    size_m: 8.5, size_ref: 'approx.; published span ~9 m', match: { groups: ['starlink'], name: '^STARLINK' } },
  { id: 'oneweb', name: 'OneWeb satellite (modelled on first-generation proportions)', builder: 'oneweb', family: 'oneweb', accuracy: 'representative',
    generation: 'not identified (proportions approximate the first-generation satellites)',
    note: 'Compact ~150 kg bus with two solar wings and Ku-band antennas facing Earth. Proportions approximated from published imagery.',
    references: ['Airbus / OneWeb Satellites: ~150 kg satellites, 1,200 km near-polar orbit'],
    size_m: 5.0, size_ref: 'approximate', match: { groups: ['oneweb'], name: '^ONEWEB' } },
  { id: 'gps', name: 'GPS satellite (modelled on Block III proportions)', builder: 'gps', family: 'gps', accuracy: 'representative',
    generation: 'not identified (GPS IIR, IIR-M, IIF and III are in service)',
    note: 'Body proportions from the GPS III fact sheet, Earth-facing L-band antenna array, two solar wings. Older blocks look different.',
    references: ['US Space Force GPS III fact sheet: 97 in wide × 70 in deep × 134 in high',
      'Air & Space Forces Magazine: GPS IIF span incl. solar panels 43.1 ft'],
    size_m: 13.0, size_ref: 'approximate span', match: { groups: ['gps-ops'], name: '^(NAVSTAR|GPS )' } },
  { id: 'galileo', name: 'Galileo satellite (modelled on FOC proportions)', builder: 'galileo', family: 'galileo', accuracy: 'representative',
    generation: 'not identified (model uses FOC proportions; IOV satellites differ slightly)',
    note: 'Body 2.5 × 1.2 × 1.1 m, 1.4 m L-band antenna facing Earth, two 1 × 5 m solar wings (14.67 m span).',
    references: ['ESA, Galileo facts and figures', 'OHB System, Galileo FOC satellites data sheet'],
    size_m: 14.67, size_ref: 'ESA: 14.67 m span (FOC)', match: { groups: ['galileo'], name: '^GSAT0' } },
  { id: 'navigation', name: 'Navigation satellite (generic)', builder: 'gps', family: 'navigation', accuracy: 'generic',
    note: 'Generic navigation-satellite geometry used for GLONASS and BeiDou; not a model of these spacecraft.',
    size_m: null, match: { groups: ['glo-ops', 'beidou'] } },
  { id: 'payload', name: 'Satellite (generic)', builder: 'payload', family: 'payload', accuracy: 'generic',
    note: 'Generic box bus with two solar wings, used when no specific model is available.', size_m: null, match: {} },
  { id: 'rocket-body', name: 'Rocket body (generic upper stage)', builder: 'rocketBody', family: 'rocket-body', accuracy: 'generic',
    note: 'Generic orbital stage: cylindrical tank structure and engine nozzle. Attitude of rocket bodies is unknown (usually tumbling).',
    size_m: null, match: {} },
  { id: 'debris', name: 'Debris fragment (generic)', builder: 'debris', family: 'debris', accuracy: 'generic',
    note: 'Irregular fragment geometry. Real fragments vary widely in size and shape.', size_m: null, match: {} },
  { id: 'unknown', name: 'Unidentified object (generic)', builder: 'unknown', family: 'unknown', accuracy: 'generic',
    note: 'Neutral geometry for objects without classification.', size_m: null, match: {} },
].map((m) => ({ source: ORBITALSHIELD, ...m }));
