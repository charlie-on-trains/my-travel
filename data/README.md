# National Rail station list

`national-rail-stations.csv` is the station reference used by the Visited
Stations page. It was prepared from the station list supplied by the site owner.
The file has one row per station code and the columns `name`, `code`, `latitude`,
and `longitude`. Blank coordinate fields are allowed; those stations remain in
the progress total but do not appear on the map.

To add a station, edit this CSV in GitHub and add a row with its name and unique
three-letter code. Add both coordinates when known; otherwise leave both fields
blank. Keep the header unchanged and do not add duplicate codes. The page reads
the CSV directly, so no generated data file or build step is needed.

The supplied spreadsheet did not identify the station list's source or licence.
Confirm its redistribution terms before deploying the data publicly.
