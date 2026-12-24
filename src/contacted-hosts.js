// Every other host a browser running this app can contact, for the table in
// About. check:contacted-hosts holds it to the Content Security Policies and
// to the README's Privacy section.
//
// `hosts` are policy sources without the scheme. When each is contacted is the
// `hosts.when.<id>` string, and what it gets beyond an ordinary request is
// `hosts.sent.<sent>`. Hosts the app only links to are not here: opening a link
// is the reader's doing, and the policy doesn't cover it.
export const CONTACTED_HOSTS = Object.freeze([
  { id: 'basemap', hosts: ['tile.openstreetmap.org', '*.tile.openstreetmap.org'], operator: 'OpenStreetMap', sent: 'mapArea' },
  { id: 'noaaMaps', hosts: ['mapservices.weather.noaa.gov'], operator: 'NOAA', sent: 'searchPoint' },
  { id: 'cone', hosts: ['services9.arcgis.com'], operator: 'Esri', sent: 'nothing' },
  { id: 'alerts', hosts: ['api.weather.gov'], operator: 'NOAA', sent: 'nothing' },
  { id: 'goes', hosts: ['cdn.star.nesdis.noaa.gov'], operator: 'NOAA', sent: 'nothing' },
  { id: 'marine', hosts: ['www.nhc.noaa.gov'], operator: 'NOAA', sent: 'nothing' },
  { id: 'fema', hosts: ['www.fema.gov'], operator: 'FEMA', sent: 'storm' },
  { id: 'tides', hosts: ['api.tidesandcurrents.noaa.gov'], operator: 'NOAA', sent: 'tideStation' },
  { id: 'radar', hosts: ['mesonet.agron.iastate.edu'], operator: 'Iowa State University', sent: 'radarFrame' },
  { id: 'sst', hosts: ['pae-paha.pacioos.hawaii.edu'], operator: 'PacIOOS', sent: 'mapArea' },
  { id: 'arcgisTiles', hosts: ['tiles.arcgis.com'], operator: 'Esri', sent: 'mapArea' },
  { id: 'geocoder', hosts: ['geocode.arcgis.com'], operator: 'Esri', sent: 'address' },
  { id: 'evacZones', hosts: ['services.arcgis.com'], operator: 'Esri', sent: 'evacPoint' },
  { id: 'globe', hosts: ['cesium.com', '*.cesium.com'], operator: 'Cesium', sent: 'nothing' },
].map(entry => Object.freeze(entry)));
