import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';

const bash = process.env.OPENGO_TEST_BASH || '/bin/bash';
const inspector = resolve(import.meta.dirname, '../scripts/verify-macos.sh').replaceAll('\\', '/');

// Test the build's decisions on other hosts without signing or running a Mac binary.
function inspect(scenario, all = false) {
  return spawnSync(bash, ['-euc', String.raw`
    export PATH="/usr/bin:$PATH"
    source "$1"
    scenario="$2"
    xcrun() {
      case "$1" in
        lipo)
          if [[ "$scenario" == wrong-arch ]]; then echo x86_64; else echo arm64; fi ;;
        vtool)
          case "$scenario" in
            no-version) echo "sdk 15.0" ;;
            inspection-failed) echo "minos 13.0"; return 17 ;;
            newer-patch) echo "minos 14.0.1" ;;
            newer-minor) echo "minos 14.10" ;;
            malformed) echo "minos 14.invalid" ;;
            wrong-platform) printf 'platform IOS\nminos 13.0\n' ;;
            multiple) printf 'minos 13.6\nminos 15.0\n' ;;
            older) printf 'platform MACOS\nminos 13.6.5\n' ;;
            *) printf 'platform MACOS\nminos 14.0\n' ;;
          esac ;;
        *) return 18 ;;
      esac
    }
    otool() {
      echo "checked $2" >&2
      echo "$2:"
      case "$scenario" in
        empty) return 0 ;;
        non-system) echo '  /opt/homebrew/lib/libz.dylib (compatibility version 1.0.0)' ;;
        *) echo '  /usr/lib/libSystem.B.dylib (compatibility version 1.0.0)'
           echo '  /System/Library/Frameworks/Metal.framework/Metal (compatibility version 1.0.0)' ;;
      esac
      if [[ "$scenario" == unreadable ]]; then return 19; fi
    }
    if [[ "$3" == all ]]; then
      verify_macos_binaries 'OpenGo Test.app/Contents' 14.0
    else
      verify_macos_binary 'OpenGo Test.app/Contents/Helpers/node' 14.0
    fi
  `, 'test', inspector, scenario, all ? 'all' : 'one'], { encoding: 'utf8', windowsHide: true });
}

test('Mac packaging inspects every executable, including the fallback engine', () => {
  const app = inspect('normal', true);
  assert.equal(app.status, 0, app.error?.message || app.stderr);
  for (const file of ['Helpers/katago', 'Helpers/katago-cpu', 'Helpers/node', 'MacOS/OpenGo']) {
    assert.ok(app.stderr.includes('checked OpenGo Test.app/Contents/' + file + '\n'), file);
  }
  assert.equal(inspect('older').status, 0);
});

test('Mac packaging rejects incomplete inspections, wrong targets and non-system libraries', () => {
  for (const scenario of ['wrong-arch', 'wrong-platform', 'no-version', 'malformed', 'newer-patch',
    'newer-minor', 'multiple', 'inspection-failed', 'empty', 'unreadable', 'non-system']) {
    const result = inspect(scenario);
    assert.ok(result.status > 0, scenario + ': ' + result.stderr);
  }
});
