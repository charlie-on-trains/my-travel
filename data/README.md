# National Rail station list

`national-rail-stations.csv` is the station reference used by the Visited
Stations page. It was prepared from the station list supplied by the site owner.
The file has one row per station code and the columns `name`, `code`, `latitude`,
`longitude`, and `region`. `region` is one of England's nine regions, `Scotland`,
or `Wales`. Blank coordinate fields are allowed; those stations remain in the
progress total but do not appear on the map.

Region values are based on station locations and the UK NUTS boundary data in
[UK-GeoJSON](https://github.com/martinjc/UK-GeoJSON), derived from ONS and
Ordnance Survey data. Stations without coordinates, and stations located just
outside a land boundary (such as a pier), were assigned using their known
location. Contains Ordnance Survey data © Crown copyright and database right
2014; see the [boundary data
licence](https://github.com/martinjc/UK-GeoJSON/blob/master/json/administrative/licence.ons.md).

To add a station, run `node tools/add-station.mjs` from a clean checkout of this
repository on the `main` branch. The helper pulls the latest CSV, prompts for
the station details, checks for duplicate codes and valid coordinates/regions,
then asks for confirmation before committing the CSV change and pushing it to
GitHub. It uses the existing `gh` CLI login and does not ask for or store a
token. Configure `gh auth login` and your Git commit name/email first.

The supplied spreadsheet did not identify the station list's source or licence.
Confirm its redistribution terms before deploying the data publicly.
