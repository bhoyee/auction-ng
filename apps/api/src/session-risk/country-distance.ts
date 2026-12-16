// Rough middle of each country (latitude, longitude), to tell whether someone
// could have travelled between two places in time. Countries only: we never
// store or look up anyone's position. A code that isn't here is never judged.
const places = `
AD 42 2|AE 24 54|AF 33 66|AG 17 -62|AI 18 -63|AL 41 20|AM 40 45|AO -12 18|AR -34 -64|AS -14 -171
AT 47 14|AU -25 134|AW 12 -70|AZ 40 48|BA 44 18|BB 13 -60|BD 24 90|BE 51 4|BF 13 -2|BG 43 25
BH 26 50|BI -3 30|BJ 9 2|BM 32 -65|BN 4 115|BO -17 -65|BR -10 -53|BS 24 -76|BT 27 90|BW -22 24
BY 53 28|BZ 17 -89|CA 56 -96|CD -3 23|CF 7 21|CG -1 15|CH 47 8|CI 8 -6|CL -33 -71|CM 6 12
CN 35 105|CO 4 -73|CR 10 -84|CU 22 -79|CV 16 -24|CW 12 -69|CY 35 33|CZ 50 15|DE 51 10|DJ 12 43
DK 56 10|DM 15 -61|DO 19 -71|DZ 30 3|EC -1 -78|EE 59 26|EG 27 30|ER 15 39|ES 40 -4|ET 9 39
FI 63 26|FJ -18 178|FR 46 2|GA -1 12|GB 54 -2|GD 12 -62|GE 42 44|GF 4 -53|GG 49 -3|GH 8 -1
GI 36 -5|GM 13 -15|GN 10 -11|GP 16 -62|GQ 2 10|GR 39 22|GT 15 -90|GU 13 145|GW 12 -15|GY 5 -59
HK 22 114|HN 15 -87|HR 45 16|HT 19 -72|HU 47 19|ID -3 115|IE 53 -8|IL 31 35|IM 54 -5|IN 22 79
IQ 33 44|IR 32 53|IS 65 -18|IT 43 12|JE 49 -2|JM 18 -77|JO 31 36|JP 36 138|KE 0 38|KG 41 75
KH 13 105|KM -12 44|KN 17 -63|KR 36 128|KW 29 48|KY 19 -81|KZ 48 67|LA 18 103|LB 34 36|LC 14 -61
LI 47 10|LK 7 81|LR 6 -9|LS -30 28|LT 55 24|LU 50 6|LV 57 25|LY 27 17|MA 32 -6|MC 44 7
MD 47 29|ME 43 19|MG -19 47|MK 42 22|ML 17 -4|MM 21 96|MN 46 104|MO 22 114|MQ 15 -61|MR 20 -11
MT 36 14|MU -20 57|MV 3 73|MW -13 34|MX 23 -102|MY 4 109|MZ -18 35|NA -22 17|NC -21 165|NE 17 9
NG 9 8|NI 13 -85|NL 52 5|NO 62 10|NP 28 84|NZ -41 174|OM 21 57|PA 9 -80|PE -10 -76|PF -18 -149
PG -6 147|PH 13 122|PK 30 70|PL 52 20|PR 18 -66|PS 32 35|PT 39 -8|PY -23 -58|QA 25 51|RE -21 56
RO 46 25|RS 44 21|RU 60 60|RW -2 30|SA 24 45|SB -8 159|SC -5 56|SD 15 30|SE 62 15|SG 1 104
SI 46 15|SK 49 20|SL 8 -12|SM 44 12|SN 14 -14|SO 6 48|SR 4 -56|SS 7 30|ST 0 7|SV 14 -89
SX 18 -63|SY 35 39|SZ -26 31|TC 22 -72|TD 15 19|TG 8 1|TH 15 101|TJ 39 71|TL -9 126|TM 39 59
TN 34 10|TO -21 -175|TR 39 35|TT 11 -61|TW 24 121|TZ -6 35|UA 49 32|UG 1 32|US 39 -95|UY -33 -56
UZ 41 64|VA 42 12|VC 13 -61|VE 7 -66|VG 18 -65|VI 18 -65|VN 16 107|VU -16 167|WS -14 -172|XK 43 21
YE 16 48|YT -13 45|ZA -29 25|ZM -14 28|ZW -19 30`;
const middle = new Map(
  places
    .trim()
    .split(/[|\n]/)
    .map((row) => {
      const [code = '', lat, lon] = row.split(' ');
      return [code, [Number(lat), Number(lon)] as const];
    }),
);

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Whether we know where it is. Tor and unknown codes have no place. */
export const knownCountry = (code: string) => middle.has(code);

/** Kilometres between the middles of two countries; null when unknown. */
export function countryDistanceKm(from: string, to: string) {
  const a = middle.get(from),
    b = middle.get(to);
  if (!a || !b) return null;
  const h =
    Math.sin(radians(b[0] - a[0]) / 2) ** 2 +
    Math.cos(radians(a[0])) *
      Math.cos(radians(b[0])) *
      Math.sin(radians(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Borders and large countries: this much distance proves nothing. */
const SLACK_KM = 2500;
/** About an airliner, door to door. */
const KM_PER_HOUR = 900;

/** Whether nobody could have moved between the two countries in that time. */
export function impossibleTravel(from: string, to: string, elapsedMs: number) {
  if (from === to) return false;
  const distance = countryDistanceKm(from, to);
  if (distance === null) return false;
  const hours = Math.max(0, elapsedMs) / 3_600_000;
  return distance > SLACK_KM + hours * KM_PER_HOUR;
}
