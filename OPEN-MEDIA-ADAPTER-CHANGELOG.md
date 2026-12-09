# Open Media Adapter v1.1

## Fixes

- Added explicit Chinese title aliases for `活死人之夜` / `活死人之夜 1968` to search Internet Archive using the English title `Night of the Living Dead`.
- Search results include the user's Chinese query in `vod_name` (for example `活死人之夜（Night of the Living Dead）`) so LibreTV's own relevance filter does not discard the English-language Archive result.
- Excludes files whose filenames explicitly indicate `no-audio` or `silent-video` from playback selection.

## Important limitations

- The alias only fixes title matching; it does not guarantee that Internet Archive currently has a qualifying, explicitly licensed, playable copy.
- Items still must pass the existing explicit Creative Commons/Public Domain metadata check.
- Filename filtering can reject files explicitly marked silent, but cannot prove that an unmarked video contains an audio track. A real playback check is still required.
- `npm run typecheck` could not be completed in the generation environment because the uploaded `node_modules` tree is incomplete (missing type definitions such as `@types/node` and `@types/react`). Run `npm ci`, then `npm run typecheck` and `npm run lint` before merging if possible.
