# Going commercial: what to swap

The page has `COMMERCIAL_MODE` and a `SOURCES` list at the top of `index.html`.
Set `COMMERCIAL_MODE=true` and anything not cleared for commercial use switches off until replaced.

| Part | Source | Commercial OK now? | What to do |
|---|---|---|---|
| Weather and snow depth | Open-Meteo free API | No (non-commercial only) | Buy a plan. Set `SOURCES.weather.base` to `https://customer-api.open-meteo.com/v1/forecast` and add `apikey`. |
| Base map | OSM tile server | No (not for heavy or commercial use) | Self-host a Protomaps file built from OSM data. |
| Satellite look | Esri World Imagery | No | Remove or replace. |
| Trees and towns | ESA WorldCover | Yes, with credit | Keep the credit line. |
| Terrain | Copernicus DEM GLO-30 | Yes, with notice | Check exact notice and disclaimer wording. |
| Live radar | Environment Canada GeoMet | Yes, with credit (Open Government Licence - Canada) | Keep the credit line. |
| Roads | OpenStreetMap data | Yes, with credit | Credit "OpenStreetMap contributors". Share-alike if the road database itself is published. |

Not a lawyer: read each licence before launch.

## Rebuilding the land tile
Run the "Build land tile" Action (Actions tab, Run workflow). Change the area in `.github/workflows/tile.yml`.
