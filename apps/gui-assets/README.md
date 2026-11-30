# GUI browser assets

The terminal and workbench Workers and the optional debugger UI serve assets from [smithersai/gui](https://github.com/smithersai/gui). The headless debugger and terminal APIs can start without browser assets.

Configure the host with the reviewed GUI release tag in `SMITHERS_GUI_RELEASE` and the SHA-256 of its `smithers-browser-assets.tar.gz` in `SMITHERS_GUI_ASSET_SHA256`. Use `SMITHERS_GUI_ASSET_ARCHIVE` with the same digest for offline builds or to exercise a GUI pull request. Start each app with its ordinary development, build or deploy command. The production workbench’s command limit must match the value used to build its GUI release.

Alchemy uploads the selected asset directory with the existing Worker and bindings. The debugger loads its assets on first enabling the UI. Each host verifies the archive before installing it in a directory named for its digest. A repeated build reuses this installation.

Run `node apps/mvp/infra/verify-gui-assets.mjs` with the release settings to exercise the actual workbench Worker and assets in workerd. Run `pnpm --dir apps/sh e2e` and `pnpm --dir apps/debugger test` against the same archive to exercise the terminal and debugger.

A production cutover requires a retained public GUI release and a verified deployment pin. The GUI pull request's Actions artifact can be used to check the host before that release.
