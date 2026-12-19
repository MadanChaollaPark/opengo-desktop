# OpenGo Desktop

OpenGo Desktop runs on Windows x64 and Apple Silicon Macs. It opens the local Go board, SGF editor and KataGo game review in your browser. Node.js, the KataGo engine and its b18 neural network are included. Game review works offline. **Online play** connects to Pandanet, Online Go Server, PlayOK or KGS and supports DGS correspondence, Tygem viewing and game record import from Fox, WBaduk and GoQuest.

## Windows 10 and 11

1. Choose **Extract All** on `OpenGo-0.3.0-windows-x64.zip`. Keep the extracted folder together.
2. Open **OpenGo.exe**. Leave its window open. **Open in browser** reopens the same local server. You can also copy its address.
3. Choose **Quit** or close the launcher window to stop OpenGo and KataGo.

The first launch tests OpenCL. Tuning can take several minutes. Choose **Use CPU** during the test to skip tuning and keep any queued review. OpenGo also tries Eigen on the CPU if the test fails. The **Log folder** button opens `%LOCALAPPDATA%\OpenGo Desktop`. This portable test build is unsigned.

If the local server times out or stops unexpectedly, choose **Retry server** in the launcher. OpenGo opens the new address when it is ready. The log keeps the earlier attempts until you quit and relaunch OpenGo.

## Review a game

1. Open an SGF or choose **Review finished game in Studio** after an online game.
2. Under **AI review → Depth**, **Standard** uses the number of visits in Settings (125 by default). Choose **Quick** to limit game review to 24 visits per position. Quick is less precise and leaves live analysis unchanged.
3. Select **Review game**. The graph fills as results arrive. An estimate appears after four positions. **Review moves** filters the largest drops by player. KataGo evaluates both sides so each move has before and after values.
4. To stop, choose **Cancel**. **Review remaining** skips unchanged positions that reached the selected visit target. It also skips completed searches that finished below target with the same visit and time limits. Older files without saved limits use the actual visit count. For a fresh pass, choose **Review game**.

During engine startup, **Queue review** saves your selection in the current tab. Keep the tab open. Analysis begins automatically when KataGo is ready. You can cancel while waiting. **Review in Studio** uses the same queue for imported records.

The browser saves review progress every 12 positions, on cancellation and when leaving Studio. Return in the same browser at the same local address. Browser storage is separate for each local port. When you repeat a complete review, OpenGo keeps the previous complete record until the new pass finishes.

Save an SGF to take your review to another browser or computer. You can save while review is running. The file includes finished positions and up to 18 moves of each best continuation. Reopen the SGF in Studio and select **Show AI best** to see the suggested line. Older records may contain just the first move.

On first run OpenGo tests the packaged engine. The Mac build tries Metal with Core ML, then Metal alone, then the CPU. The Windows build tries OpenCL, then the CPU. Hover over the engine status to see the backend.

If a previously working GPU engine stops and exhausts its restart attempts, OpenGo tests the bundled CPU engine. Keep Studio open so the review can resume from its unfinished positions. A successful switch saves the CPU profile for future launches. To test the GPU again, open **Settings**, select **Try GPU again when I apply settings** and choose **Apply settings**. If you set a custom executable, model or configuration path, check those paths before repairing. Automatic switching applies only to the bundled configuration. The engine profiles target boards up to 19×19.

## Online play and game records

Choose a server in **Online play**. Only OGS, Pandanet, KGS and PlayOK participate in the shared Automatch feature. Each external service controls its own accounts, availability and rules. Use AI review after the game ends.

| Server | How to play | How to review |
| --- | --- | --- |
| Fox Weiqi | Use the [official client](https://www.foxwq.com/soft/foreign.html?lang=en). | Choose **Browse recent Fox games**, enter a public Fox share link or game ID, or open a local SGF. |
| Tygem | Sign in on Tygem and open its game room. **Watch here** loads its guest lobby. | Drop a GIB or SGF into the Tygem panel. |
| OGS | Sign in or watch as a guest inside Studio. | Open the finished game in Studio. |
| Pandanet | Choose guest viewing or sign in. The native IGS connection uses plaintext and requires your explicit acknowledgement before password sign-in. | Open a completed game in Studio. |
| KGS | Sign in with a KGS account, or open the linked browser client. | Choose review or SGF download after play. |
| WBaduk | Use the installed WBaduk client. The public website currently uses HTTP. Use the installed client for authentication. | Drop NGF or SGF files into WBaduk. Check the board and komi before review. |
| GoQuest | Use the official [iOS](https://apps.apple.com/us/app/goquest/id834841918) or [Android](https://play.google.com/store/apps/details?id=fm.wars.goquest) app. | Paste a share message or public kifu.questgames.net link, paste SGF text or open an SGF. If the link expired, use a saved record. For links missing komi, verify the editable default of 7. |
| Dragon Go Server | Use a DGS handle for correspondence turns or visit DGS for challenges, handicap setup and scoring. | Open a public game number or DGS link. Review is available on finished records. |
| PlayOK | Open the guest lobby or sign in, then select a table. | Review the finished game or save an SGF. |

Fox, WBaduk and GoQuest accounts stay in their respective clients. On Windows, the launcher buttons open a local file picker for the Fox and WBaduk applications. Choose the installed executable and check the path before confirming. OpenGo does not install these third-party clients.

The DGS integration uses the [Quick Suite](https://www.dragongoserver.net/faq.php?cat=215&read=t) over HTTPS. The session is held in memory. Use **Refresh** to check for turns. For an ordinary game where it is your turn, choose a point or enter a coordinate, check the confirmation and send the move. If the network fails during submission, verify the current game on DGS before retrying. Private notes and conditional moves are excluded from imported records.

For local game files, choose multiple records to switch between them. **Save SGF** exports a portable copy. Keep the original files for information such as chat that may not convert. Public game links contact the named service. Local file review works offline.

## Tygem

Under **Online play → Tygem**, choose **Watch here** to load the official web lobby inside Studio. **Close viewer** ends the embedded session. Some browsers restrict embedded content or third-party sign-in. Use **Open game room** for a separate tab. **Return to game room** reuses the tab launched by this Studio page. If you opened Tygem elsewhere, switch to that tab yourself to avoid disconnecting it.

To play, choose **Sign in on Tygem** and select the Google G on Tygem’s site. Use the same browser profile to open the room. [Tygem handles sign-in and matchmaking](https://m.tygem.com/notice/notice_view.html?seq=4995). Studio does not read the other tab, save credentials, join Tygem’s queue or import live moves.

For completed games, choose or drop one or more saved GIB or SGF files on the Tygem screen. Pick a record, check the final board and select **Review in Studio** or **Save SGF**. GIB import reads the played line, including Tygem handicap placement, player names, ranks, date, komi and supported results. The default is 19×19 with Korean rules. Select the correct board size for smaller GIB records. If komi is missing the importer assumes 6.5 for an even game and 0 for handicap. Check game information in Studio before relying on estimates. Legacy Korean and Chinese files are supported. Settings lets you choose a fallback encoding.

The general **Open** button and drag-and-drop in Studio also accept 19×19 GIB records. They save as SGF. Keep the original GIB for proprietary data such as chat or timing details.

## Find a game on Pandanet

In **Online play → Pandanet**, sign in and choose **Pandanet Automatch** to search only that server. **Find opponent** lets you choose a board size, time control and handicap range. The queue count covers the same board and time across all ranks and rooms. OpenGo shows when Pandanet acknowledges your search and checks the entry about every 30 seconds. **Cancel search** withdraws it.

On the Studio dashboard, **Automatch** searches across servers and stops the remaining searches when a game starts. The toolbar search times out after three minutes. For a longer Pandanet search, use **Find opponent → Start search**.

## Install on macOS

Requirements are an Apple Silicon Mac with macOS 14 or later, and a browser. Internet access is only needed for online features.

1. Open the DMG and drag **OpenGo.app** into **Applications**.
2. Double-click **OpenGo**. The launcher stays in the Dock and opens the web interface as soon as the local server is ready.
3. Use **OpenGo → Open OpenGo** to reopen the browser tab. Use **Quit OpenGo** to stop the server.

To use a different browser, choose **OpenGo → Copy Address** and paste the address into that browser. The command becomes available when the local server is ready and includes the port OpenGo actually started on. If macOS can’t open your browser, you can also choose **Copy Address** in the alert.

If the local server fails to start, times out, or quits unexpectedly, choose **Retry** in the alert to start it again. Choose **Cancel** to leave OpenGo idle and try later with **OpenGo → Open OpenGo**. Both options preserve earlier log entries until you quit and relaunch the app.

Choose **OpenGo → Show Server Log in Finder** to locate the current log, even after you dismiss a startup error. OpenGo keeps the log reserved after **Cancel** so another copy can’t erase the failure details. If another copy has `server.log` open or the file is unwritable, OpenGo tries `server-fallback.log` in the same folder. If both files are unavailable, OpenGo starts the server without logging and disables the log command for that attempt.

To check the running app’s version and build number, switch to OpenGo with **Command-Tab** and choose **OpenGo → About OpenGo**.

The local test build is ad hoc signed. Developer ID signing and Apple notarization are needed for general distribution to other Macs.

Both launchers use loopback port 17471 and try up to 17480 when the preferred port is occupied. Mac settings, the analysis configuration and startup log are under `~/Library/Application Support/OpenGo Desktop/`. The bundled model is verified during setup. The new desktop engine profile leaves earlier `install.json` files intact.

## Rebuild and test

Both builds check `vendor/opengo.bundle` in an empty Git repository before downloading dependencies. The bundle must contain the full history of `main`, and its tip must match the single commit ID in `vendor/opengo.commit`. Update both files together. The builds archive the pinned server and web files with Git line-ending conversion disabled and verify the SHA-256 digests of downloaded dependencies. Outputs and their checksums are under `dist/`.

The scripts reuse verified downloads in `.build/downloads/`. Each run extracts sources into its own temporary directory and builds native dependencies there. This prevents a previous build or a simultaneous Windows and Mac build from changing the inputs. Allow time for a full native rebuild on macOS. Existing build logs remain under `.build/`.

- Run `./scripts/build-windows.sh` on macOS with Git supporting `git archive --mtime`, curl, shasum, tar and unzip. It fetches a pinned LLVM-MinGW compiler for the native x64 launcher. On Linux, supply LLVM-MinGW on PATH.
- Run `./scripts/build-dmg.sh` on Apple Silicon with Xcode, CMake and Ninja. It builds both engines and links the Metal backend against static Protobuf and Abseil libraries. Check `.build/metal-build.log` for build diagnostics.
- Run `node --test tests/*.test.mjs` on the Mac build host for launcher and packaging tests.

The Windows build uses the pinned app commit’s timestamp for ZIP entries. A temporary Git index in the build directory fixes file order and permissions. To check repeatability, build twice with the same toolchain and compare the ZIP checksums.

Both builds reserve a per-archive update directory under `dist/` while installing an archive and its checksum. A failed replacement or final verification restores the previous files. If a hard interruption leaves an update directory behind, check that no other build is using it and preserve any `previous-` backups before moving it aside. Verify the archive against its named checksum before distribution.

On Windows with LLVM-MinGW on PATH, `node --test tests/windows-retry.test.mjs` exercises launcher recovery and shutdown with a local test server. To inspect the extracted folder without launching its executables, run `node tests/verify-packages.mjs --windows-dir C:\Games\OpenGo` from the checkout with Git and Node.js 24 on PATH. This checks the executable headers, model, desktop bootstrap, pinned app files and the full Studio checksum list.

Both the build and the folder check compare Node, both KataGo executables and their DLLs with `scripts/windows-runtime.sha256`. When updating those dependencies, first verify the upstream ZIP checksums and extract the runtime into a fresh folder as in `scripts/build-windows.sh`. From that runtime directory, run `(export LC_ALL=C && shasum -a 256 eigen/* node.exe opencl/*)`. Review the changes to the file list and digests before replacing the manifest.

Run the following commands in PowerShell from the checkout to test an extracted package. Each run uses a fresh profile, loads Studio, checks all 17 positions in the sample game and verifies that Quit releases the server port.

The first command also reviews the 200-move game at 24 and 125 requested visits. The second simulates a missing OpenCL executable and checks that the bundled Eigen CPU engine reviews the sample. The third repeats that fallback check and adds one 200-move review at four requested visits per position. Use either `-LongGame` or `-LongGameVisits` for a long review.

```powershell
.\tests\verify-windows.ps1 -App C:\Games\OpenGo -LongGame
.\tests\verify-windows.ps1 -App C:\Games\OpenGo -ForceFallback
.\tests\verify-windows.ps1 -App C:\Games\OpenGo -ForceFallback -LongGameVisits 4
```

On the Mac build host, check a mounted DMG on its own with `node tests/verify-packages.mjs --mac-app /Volumes/OpenGo/OpenGo.app`. This verifies the signature, checks arm64 architecture, deployment targets and linked libraries for all four executables, and compares the app resources with Git.

To run the mounted app without Homebrew access, use these commands. The second command simulates an unavailable primary engine.

```sh
app=/Volumes/OpenGo/OpenGo.app
"$app/Contents/Helpers/node" tests/verify-runtime.mjs "$app" --isolate-homebrew
"$app/Contents/Helpers/node" tests/verify-runtime.mjs "$app" --isolate-homebrew --force-fallback
```

To benchmark a running build, pass its local URL with trailing slash, resources directory, SGF and visit count. The timer excludes startup. The runner checks that every requested turn produces one final result. It reports positions per minute, elapsed time and time to first result.

The `visits` field records the requested target. Check `min`, `meanVisits`, `max`, `belowRequested` and `aboveRequested` for actual search depth. A time limit can shorten a search, and multiple threads can finish above the target. The command also records `timeLimitSeconds` (zero means unlimited) and `numThreads` from Settings for comparison between builds.

For reviews over 50 positions, the runner writes progress to standard error after the first result, every 25 positions, and on completion. If a minute passes between updates, the next result also triggers a report. Each update shows the latest position’s visit count and total elapsed time. Standard output still contains just the final summary.

```sh
"$app/Contents/Helpers/node" tests/review-runner.mjs http://127.0.0.1:17471/ "$app/Contents/Resources" tests/long.sgf 125
```

Package checks also compare the Windows sample game and instructions or the Mac app metadata with the checkout. Both platforms require the bundled notices and licenses.

Keep the generated `.zip.sha256` beside the ZIP. Both ZIP checks below stream the archive through SHA-256, require the checksum to name that exact file and check the member paths before extracting into a temporary directory. A matching checksum detects corruption. It does not authenticate the publisher.

Use Git and Node.js 24 to check the Windows ZIP on its own. The verifier uses `tar.exe` on Windows and `unzip` on macOS and Linux. It checks the launcher’s product name, original filename and numeric and displayed versions against the release in `src/Info.plist`. These metadata checks do not authenticate the executable.

```sh
node tests/verify-packages.mjs --windows-zip dist/OpenGo-0.3.0-windows-x64.zip
```

To check the two packages against the Git bundle, run this on the Mac build host. It verifies the native executable formats, model hash, deployment targets, code signature and bundled server and browser files.

```sh
node tests/verify-packages.mjs /Volumes/OpenGo/OpenGo.app dist/OpenGo-0.3.0-windows-x64.zip
```
