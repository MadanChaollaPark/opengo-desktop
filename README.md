# OpenGo Desktop

An Apple Silicon macOS launcher and disk image for OpenGo. It starts the bundled local server and opens the familiar OpenGo interface in your default browser. From there, **Online play** opens Pandanet, Online Go Server, PlayOK, or KGS, and can launch Tygem's official web game room. The app bundles Node.js and KataGo. On first launch, the model downloads in the background and the app shows its progress while online play remains available.

## Find a game on Pandanet

In **Online play → Pandanet**, sign in and choose **Pandanet Automatch** to search only that server. **Find opponent** lets you choose a board size, time control and handicap range. The queue count covers the same board and time across all ranks and rooms. OpenGo shows when Pandanet acknowledges your search and checks the entry about every 30 seconds. **Cancel search** withdraws it.

On the Studio dashboard, **Automatch** searches across servers and stops the remaining searches when a game starts. The toolbar search times out after three minutes. For a longer Pandanet search, use **Find opponent → Start search**.

## Install the local test build

Requirements are an Apple Silicon Mac with macOS 14 or later, a browser, and an internet connection for online play and the first KataGo model download.

1. Open the DMG and drag **OpenGo.app** into **Applications**.
2. Double-click **OpenGo**. The launcher stays in the Dock and opens the web interface as soon as the local server is ready.
3. Use **OpenGo → Open OpenGo** to reopen the browser tab. Use **Quit OpenGo** to stop the server.

To use a different browser, choose **OpenGo → Copy Address** and paste the address into that browser. The command becomes available when the local server is ready and includes the port OpenGo actually started on. If macOS can’t open your browser, you can also choose **Copy Address** in the alert.

If the local server fails to start, times out, or quits unexpectedly, choose **Retry** in the alert to start it again. Choose **Cancel** to leave OpenGo idle and try later with **OpenGo → Open OpenGo**. Both options preserve earlier log entries until you quit and relaunch the app.

Choose **OpenGo → Show Server Log in Finder** to locate the current log, even after you dismiss a startup error. OpenGo keeps the log reserved after **Cancel** so another copy can’t erase the failure details. If another copy has `server.log` open or the file is unwritable, OpenGo tries `server-fallback.log` in the same folder. If both files are unavailable, OpenGo starts the server without logging and disables the log command for that attempt.

To check the running app’s version and build number, switch to OpenGo with **Command-Tab** and choose **OpenGo → About OpenGo**.

The local test build is ad hoc signed. Developer ID signing and Apple notarization are needed for general distribution to other Macs.

OpenGo normally serves on port 17471 over loopback. If that port is in use it tries ports 17472 through 17480. The model, settings, and startup log are stored in `~/Library/Application Support/OpenGo Desktop/`. If the model download fails, use **Install KataGo** in the browser to retry. Setup verifies the network checksum before installing it.

## Rebuild

Run `./scripts/build-dmg.sh` on Apple Silicon with Xcode and CMake installed. The script checks the pinned download hashes, builds a native arm64 KataGo with the Eigen CPU backend, bundles the arm64 Node.js runtime, and verifies the application signature and disk image. The DMG and its checksum are in `dist/`.

`vendor/opengo.commit` pins the full OpenGo commit. The matching `vendor/opengo.bundle` contains its Git history so the build works from this repository alone. The packaging script archives the pinned server and web source into the app. Launch and packaging code live in this repository.

For a manual review check, open `tests/sample.sgf` in OpenGo and select **Review game** once KataGo is ready. The 16-move sample should fill the graph and show the biggest win-rate swings.

To verify a fresh runtime using the app's own Node.js binary, run this from the repo after installing the DMG. The isolation option blocks access to Homebrew's standard prefixes and the test uses an empty application data directory.

```sh
"/Applications/OpenGo.app/Contents/Helpers/node" \
  tests/verify-runtime.mjs "/Applications/OpenGo.app" --isolate-homebrew
```
