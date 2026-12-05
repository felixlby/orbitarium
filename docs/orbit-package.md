# Orbitarium map packages

The desktop service at `http://127.0.0.1:8766/` reads the local SQLite library. The default static build checks the upstream catalogs on each open. It loads missing or newer fallback records from the release's hash-verified files. A single-file snapshot can be built with `--offline`. A static page stores display preferences in the browser and has no orbital import controls. Clearing site data resets those preferences. The helper on port 8765 handles trajectory requests for the desktop application.

## Desktop data directory

| Location | Contents |
| --- | --- |
| `data/orbits.sqlite3` | Authoritative database. It contains the selected base ZIP, the published base, Inspector sidecars, imported TLEs, sampled arcs and edition metadata. SQLite can create WAL and SHM files beside it while in use. |
| `data/catalog/<revision>/` | Cached upstream publication files verified against the Cislunar Eye manifest. A successful update installs them and their map package into SQLite. |
| `data/exports/orbitarium.zip` | Default destination for a portable snapshot of the currently selected map and its applicable updates. |
| `dist/` | Generated map, initial package and optional Inspector with its relative sidecars. |
| `build/` | Scientific build products, tests and older local caches. The first desktop startup can read `build/online/active.json` and successful trajectories in `build/neocp-refresh.json`. |

The first startup seeds an empty library from the distributed map, sidecars and existing successful candidate fits. Later starts open the database directly. The first visit from each existing desktop browser profile copies available legacy IndexedDB imports into the library. The browser must visit the same origin and use the profile that originally held the data. Imports previously held by another origin, such as a file URL, can be added through the desktop file picker using their original files.

Desktop ZIP imports select the verified package in one database transaction. TLE imports merge across packages by NORAD number and newer epoch. Horizons, SSCWeb and requested NEOCP trajectories belong to their destination package. Additional arcs in the published catalog survive a catalog refresh. Switching back to an imported package restores its trajectories. Inspector uses the published Cislunar Eye edition, shows its own build date and restores saved trajectories applicable to that scene. Map tabs check the database revision when brought to the foreground and every 30 seconds while visible.

## Build and publish

Run these commands from the project directory with Node.js 22 or newer and installed dependencies.

```sh
npm run build
npm run pack -- --data dist/data --leo-catalog dist/keeptrack-catalog.js
npm run build -- --overlay online-orbits.json
python scripts/export_library.py
npm run build -- --package data/exports/orbitarium.zip --config web/map/config.json --out build/publish/index.html
```

The final two commands publish the selected database contents. The exporter reads a consistent database snapshot, combines its base package and imported records, and verifies the result with the browser package reader before replacing the output. `--out` on the exporter selects a different ZIP destination. For hosting add `--hosted` and publish the generated `index.html`, `assets/`, `fallback/`, and the `catalog-meta.json` and `elements.bin` produced by `python scripts/refresh_public_elements.py dist`. An explicit `--offline` export embeds the snapshot instead. The ZIP alongside it is suitable for transport and reimport. The optional static Inspector requires its generated `inspector.html` and accompanying sidecars. The data timestamp in an exported map records the database update, independently of the HTML build and ZIP creation times.

For source-based builds, `--data` selects a catalog directory and `--leo-catalog` accepts KeepTrack records, TLE text or the bundled JS sidecar. Repeated `--overlay` arguments apply in order. A pack-only build produces a ZIP. Rebuild the HTML to publish new static data or defaults.

## Members

| Member | Purpose |
| --- | --- |
| `manifest.json` | Schema `orbitarium/1`, build and packaging times, UTC coverage, ICRF sample convention, km and km/s units, byte count and SHA-256 for each other member. |
| `context.json` | Earth orientation quaternions, solar and lunar geocentric state samples and the reference epoch. |
| `catalog.json` | Regime colors and stable target IDs, names, source, optional identifiers, catalog object types and orbit references. A catalog-only target can have a null orbit. |
| Track chunk, e.g. `targets-lunar.json` | Object keyed by track ID. A track has a center (`earth` or `moon`), dtype (`f32` or `f64`) and ordered segments. Each segment holds UTC Unix `t0_ms`, `step_s`, sample count `n`, and base64 little-endian `rv` with six position and velocity values per sample. |
| `tle.json` | Object keyed by NORAD ID. Each value contains the two original TLE lines with their epoch and checksum. SGP4 uses TEME internally. |
| `online.json` | Optional track chunk for Horizons, SSCWeb and requested NEOCP objects. |

Orbit references have `kind` (`samples` or `tle`), `file` and `key`. Imported TLEs merge by NORAD and epoch. A matching TLE can also be stored as `alternateTle`. When several sampled solutions cover one target, `orbit` is the last reference and the optional `priorSampleOrbits` array references earlier solutions in import order. During overlap, official reconstruction and final archives take precedence, followed by operational positions and official predictions. Within a class the preferred timestamp is mission publication, then file modification when publication is unavailable, then first retrieval. Retrieval resolves remaining ties. Legacy records still use import order and fill gaps where official samples are unavailable. Each segment retains its own reference center, scientific source and quality. Target source values are `catalog`, `keeptrack`, `horizons`, `sscweb`, `request` and `mission`.

An official segment carries a `product` object. Its `id`, `url` and `kind` identify the solution. Time schema 2 records `publishedUtc` (mission-declared publication), `fileModifiedUtc` (HTTP Last-Modified), `observationCutoffUtc`, product `coverageStartUtc` and `coverageEndUtc`, `reconstructedThroughUtc`, `predictionThroughUtc` and `retrievedUtc`. Unreported times are null. The segment grid gives the sampled interval actually available in the map. `contentSha256` and `hashBasis`, when present, identify downloaded file or extracted SPK content. Legacy adapters' old HTTP modification stamps are relabeled on import.

The desktop library retains versioned prediction samples in the `prediction_archive` table. The same input is deduplicated independently of retrieval time. An updated file with the same name can add a new version. To export the active scope's history for offline comparison, run `python scripts/export_library.py --history-out wind-history.jsonl.gz --target wind`. Each gzip-compressed JSON Lines record contains the target, immutable archive digest, UTC product metadata and original sampled position/velocity grids. Ordinary map exports read the operational catalog. Coverage is limited to successfully obtained products, covering the requested grid.

The Pages build stores the public forecast history and current mission products on the `official-forecasts` branch. Its scheduled job checks orbit products every two hours, restores the previous records and publishes the updated mission supplement. Release pushes can publish the committed package and existing official records immediately.

## Adding fetched trajectories

Supply a JSON array containing one record per result. Set `id` to the existing catalog ID to update a spacecraft, or assign a stable new ID. Preserve exact MPC designation case. Set `name`, `source`, optional `regime` and `retrieved`, and `track` in the chunk format above. The desktop Horizons response already contains a serializable `track`; a NEOCP helper response carries it at `object.track`. For SSCWeb, use the existing GEI J2000 conversion and velocity estimation before encoding the resulting Float64 segments. Store each segment separately to preserve gaps. A zero result from a provider contributes no orbit to the package.

Alternatively a NEOCP overlay may contain the helper's original `object`, plus a stable `id` and `source: "request"`. An SSCWeb overlay can supply `positions: {mission, dates, axes, step_s}` alongside its ID, name and source. Use UTC date strings and three arrays of GEI J2000 coordinates in km for `axes`. The packer converts these samples and estimates velocities with the same SSCWeb adapter used by the original viewer.

## Code ownership

- `src/cle/` and `src/orbitarium/` contain the local scientific pipeline and desktop data service.
- `src/package/` assembles and validates the package and bundles the static site. `scripts/build_site.mjs` and `scripts/online.py` are command entry points.
- `web/data/` validates package inputs. `web/orbits/` provides shared sampling, TLE propagation and conversion. The rendering interface uses geocentric ICRF states at a UTC epoch.
- `web/map/` owns the map, screen picking, labels and active trajectories. The map uses the original body textures, ephemeris interpolation, sky renderer and palette.
- `web/ui/` and `web/leo/` retain the separate inspector UI. The old integration example and notes live in `docs/history/`.
- `dist/` contains generated browser files. `build/` contains local caches, test outputs and legacy caches.
