# Third-party notices for the offline ad-blocking engine

`engine.bin` is a serialized `FiltersEngine` built from third-party filter
lists. It is a transformed, deduplicated, optimized and compressed form of the
original text lists, not a copy of their source files.

Build output: **5,413,945 bytes**, SHA-256
`dc5dab0eff29e212cc8200217dc827d81fd011d39cef35b774853539efaa28ca`
(120,321 network filters, 36,883 cosmetic filters).

## Pinned data revision

Every list and `resources.json` is downloaded from the immutable Ghostery
Adblocker commit **`6f0610bf5eec1f31c4975ce0e707cdf47023e5b5`**:

<https://github.com/ghostery/adblocker/tree/6f0610bf5eec1f31c4975ce0e707cdf47023e5b5/packages/adblocker/assets>

Immediate source URL pattern:

`https://raw.githubusercontent.com/ghostery/adblocker/6f0610bf5eec1f31c4975ce0e707cdf47023e5b5/packages/adblocker/assets/<path>`

This is the same revision as the `gitHead` of npm package
`@ghostery/adblocker@2.20.3`, used to build and serialize the engine.

| Source group | Files at the pinned revision | Original upstream | Licence used here |
| --- | --- | --- | --- |
| EasyList / EasyPrivacy | `easylist/easylist.txt`, `easylist/easyprivacy.txt` | <https://easylist.to/> and <https://github.com/easylist/easylist>; snapshot commits `436bb3af052fc0d94dbeb063ec309d068e3df0db` / `2ca3e18d690fa9be5e816ddc9c8293a03722dc0c` | GPL-3.0-or-later **or** CC-BY-SA-3.0-or-later; this distribution uses **CC BY-SA 3.0**. Attribution: "The EasyList authors (<https://easylist.to/>)". See `LICENSE-CC-BY-SA-3.0.txt`. |
| Peter Lowe's Ad and tracking server list | `peter-lowe/serverlist.txt` | <https://pgl.yoyo.org/adservers/> · policy: <https://pgl.yoyo.org/adservers/policy.php> | No SPDX licence. The author explicitly permits combining and republishing the list. See `NOTICE-PETER-LOWE.txt`. |
| uBlock Origin filters | `ublock-origin/badware.txt`, `filters-2020.txt`, `filters-2021.txt`, `filters-2022.txt`, `filters-2023.txt`, `filters-2024.txt`, `filters.txt`, `quick-fixes.txt`, `resource-abuse.txt`, `unbreak.txt`, `privacy.txt` | <https://github.com/uBlockOrigin/uAssets/tree/master/filters> · <https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE> | **GPL-3.0**. See `LICENSE-GPL-3.0.txt`. |
| uBlock Origin scriptlets / redirect resources | `ublock-origin/resources.json` (the file used by `fetchResources`) | <https://github.com/gorhill/uBlock> · <https://github.com/gorhill/uBlock/wiki/Resources-Library> · <https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE> | **GPL-3.0**. See `LICENSE-GPL-3.0.txt`. |
| Ghostery Adblocker | library and serialization format used by the build | <https://github.com/ghostery/adblocker/tree/6f0610bf5eec1f31c4975ce0e707cdf47023e5b5> | **MPL-2.0**. See `LICENSE-MPL-2.0.txt`. |

The EasyList material is redistributed under CC BY-SA 3.0 with the changes
identified above (parsed, combined, deduplicated, optimized and serialized into
`engine.bin`). All sources above were verified as redistributable; none were
omitted from the build.

## Reproducibility procedure

1. Use Node.js with global `fetch` (tested with Node.js 26.13.1) and
   `@ghostery/adblocker` **2.20.3** (npm `gitHead`
   `6f0610bf5eec1f31c4975ce0e707cdf47023e5b5`, MPL-2.0). Serialization is
   library-version specific.
2. From the project root run: `node scripts/build-adblock-engine.js`.
3. The script downloads the 14 lists and `resources.json` only from the pinned
   commit above; it never uses the mutable `master` branch.
4. Expected result: 5,413,945 bytes, SHA-256
   `dc5dab0eff29e212cc8200217dc827d81fd011d39cef35b774853539efaa28ca`,
   120,321 network and 36,883 cosmetic filters.
5. Re-running the build produces the same bytes (verified by two consecutive
   runs). The engine is offline at runtime; network access is only needed while
   running this build script.
