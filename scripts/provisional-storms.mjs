// The storms in data/provisional-season.json, as the NHC product each one links
// to gives them. build-provisional-season.mjs adds the tracks and writes the file.
//
// These rows are typed in. The bulletins are text and the final reports are PDFs,
// and the track file NHC posts beside a report leaves out a landfall that falls
// off the hour: Bertha's at 10:45 is in the report's table and not in the file.
//
// When `npm run check:provisional-reports` names a storm, replace its source with
// the report, and its values with the rows of the report's best-track table that
// `report_row` names by page and time. The builder compares them with NHC's track
// file, and won't write the layer until every posted report is used.
//
// When NHC adds the season to HURDAT2 the map stops showing the layer, and SEASON
// and STORMS move on to the next one.
const ARCHIVE = 'https://www.nhc.noaa.gov/archive/2026/';
const REPORTS = 'https://www.nhc.noaa.gov/data/tcr/';

export const SEASON = 2026;

export const STORMS = [
  {
    id: 'AL012026',
    name: 'Arthur',
    source: { kind: 'report', url: `${REPORTS}AL012026_Arthur.pdf` },
    // Page 3: "the best track does not include a landfall point as the center
    // generally straddled the Upper Texas coast."
    impact: { kind: 'straddled', state: 'Texas', t: '2026-06-17T18:00:00Z', lat: 28.7, lon: -95.5, wind: 50, report_row: 'Table 1, page 8, 17/1800' },
  },
  {
    id: 'AL022026',
    name: 'Bertha',
    source: { kind: 'report', url: `${REPORTS}AL022026_Bertha.pdf` },
    landfalls: [
      { t: '2026-07-22T19:00:00Z', lat: 29.9, lon: -89.4, wind: 40, pres: 1000, state: 'Louisiana', place: 'St. Bernard Parish', report_row: 'Table 1, page 11, 22/1900' },
      { t: '2026-07-23T10:45:00Z', lat: 29.6, lon: -92.2, wind: 40, pres: 1003, state: 'Louisiana', place: 'Vermilion Parish', report_row: 'Table 1, page 11, 23/1045' },
    ],
  },
  {
    id: 'AL052026',
    name: 'Edouard',
    source: { kind: 'bulletin', url: `${ARCHIVE}al05/al052026.update.09011924.shtml` },
    landfalls: [
      { t: '2026-09-01T19:20:00Z', lat: 29.7, lon: -93.8, wind: 50, pres: 996, state: 'Louisiana', place: 'Johnson Bayou' },
    ],
  },
  {
    id: 'AL092026',
    name: 'Isaias',
    source: { kind: 'bulletin', url: `${ARCHIVE}al09/al092026.update.10100129.shtml` },
    landfalls: [
      { t: '2026-10-10T01:30:00Z', lat: 30.4, lon: -86.5, wind: 90, pres: 971, state: 'Florida', place: 'Destin' },
    ],
  },
  // Closest approach and warnings as NHC's advisory nearest the time gave them.
  {
    id: 'CP012026',
    name: 'Lala',
    source: { kind: 'advisory', url: `${ARCHIVE}cp01/cp012026.public.015.shtml` },
    impact: { kind: 'passed', state: 'Hawaii', t: '2026-08-16T03:00:00Z', lat: 18.7, lon: -156.0, wind: 70, miles: 30, place: 'South Point', warning: 'hurricane', area: 'Hawaii County' },
  },
  {
    id: 'EP122026',
    name: 'Lowell',
    source: { kind: 'advisory', url: `${ARCHIVE}ep12/ep122026.public.049.shtml` },
    impact: { kind: 'passed', state: 'Hawaii', t: '2026-09-08T09:00:00Z', lat: 21.9, lon: -160.8, wind: 95, miles: 90, place: 'Lihue', warning: 'hurricane', area: 'Kauai County' },
  },
  {
    id: 'EP152026',
    name: 'Nolo',
    source: { kind: 'advisory', url: `${ARCHIVE}ep15/ep152026.public.024.shtml` },
    impact: { kind: 'passed', state: 'Hawaii', t: '2026-09-26T15:00:00Z', lat: 16.9, lon: -155.5, wind: 90, miles: 145, place: 'South Point', warning: 'tropical-storm', area: 'Hawaii County' },
  },
];
