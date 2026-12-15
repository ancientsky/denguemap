// The 22 county/city codes (內政部 5-digit administrative codes) in the conventional north-to-south order used by
// Taiwan government lists. Kept dependency-free so the embed bridge can validate a host's county without
// loading the boundary file.
export const COUNTY_CODES = ['63000', '65000', '68000', '66000', '67000', '64000', '10017', '10018', '10004', '10005', '10007', '10008', '10009', '10020', '10010', '10013', '10002', '10015', '10014', '10016', '09020', '09007'] as const;
