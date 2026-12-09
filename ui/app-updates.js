// 업데이트 확인과 설치 UI (스펙 §9.4).
'use strict';
const AppUpdates = (() => {
  const retryAfter = 24 * 60 * 60;
  const restartNotice = '설치 후 Glide가 자동으로 다시 열립니다.';
  let current, checkTimer, dismissedVersion, downloadedVersion;
  let checking = false, installing = false, showingCompletion = false;

  function settingsStatus(message = '') {
    const status = $('#settingsReleaseStatus');
    status.textContent = message;
    status.hidden = !message;
  }

  function schedule(seconds) {
    clearTimeout(checkTimer);
    if (current?.enabled && navigator.onLine) {
      checkTimer = setTimeout(() => void check('scheduled'), seconds * 1000);
    }
  }

  function showOffer(message, action) {
    const panel = $('#appUpdate');
    const version = current?.version;
    if (!version || version === dismissedVersion) {
      panel.hidden = true;
      return;
    }
    const downloadOnly = current.downloadOnly;
    const ready = downloadOnly && downloadedVersion === version;
    $('#appUpdateTitle').textContent = ready ? '다운로드 완료' : `새 버전 v${version}`;
    $('#appUpdateStatus').textContent = message ?? (ready ? `Glide v${version} 설치 파일을 저장했습니다.` :
      downloadOnly ? '설치 파일을 다운로드할 수 있습니다.' : restartNotice);
    $('#appUpdateProgress').hidden = true;
    $('#appUpdateActions').hidden = false;
    $('#appUpdateLater').hidden = false;
    $('#appUpdateLater').textContent = ready ? '닫기' : '나중에';
    $('#appUpdateInstall').hidden = false;
    $('#appUpdateInstall').textContent = action ?? (ready ? '다운로드 폴더 열기' : downloadOnly ? '다운로드' : '지금 업데이트');
    $('#appUpdateDone').hidden = true;
    panel.hidden = false;
  }

  function downloadProgress() {
    const progress = $('#appUpdateProgress');
    const bar = $('#appUpdateBar');
    const percent = $('#appUpdatePercent');
    bar.removeAttribute('value');
    percent.textContent = '';
    progress.hidden = false;
    $('#appUpdateStatus').textContent = '다운로드 중…';
    const channel = new T.core.Channel();
    channel.onmessage = (value) => {
      if (progress.hidden) return;
      bar.value = value;
      percent.textContent = `${value}%`;
    };
    return channel;
  }

  async function downloadInstaller(version) {
    $('#appUpdateActions').hidden = true;
    try {
      await invoke('download_release_installer', { version, progress: downloadProgress() });
      downloadedVersion = version;
      showOffer();
      return true;
    } catch (error) {
      downloadedVersion = null;
      showOffer(errText(error), '다시 시도');
      return false;
    } finally {
      $('#appUpdateProgress').hidden = true;
    }
  }

  async function installerAction() {
    if (checking || !current?.version) return;
    if (downloadedVersion !== current.version) {
      if (!navigator.onLine) {
        showOffer('인터넷 연결을 확인해 주세요.', '다시 시도');
        return;
      }
      await check('manual');
      return;
    }
    const action = $('#appUpdateInstall');
    action.disabled = true;
    try {
      await invoke('open_release_download_folder');
    } catch (error) {
      showOffer(errText(error));
    } finally {
      action.disabled = checking;
    }
  }

  function showCompletion(version) {
    showingCompletion = true;
    $('#appUpdateTitle').textContent = '업데이트 완료';
    $('#appUpdateStatus').textContent = `Glide v${version}`;
    $('#appUpdateLater').hidden = true;
    $('#appUpdateInstall').hidden = true;
    $('#appUpdateDone').hidden = false;
    $('#appUpdate').hidden = false;
  }

  async function check(mode) {
    const manual = mode === 'manual';
    if (mode !== 'status' && !navigator.onLine) {
      if (manual) settingsStatus('인터넷 연결을 확인해 주세요.');
      return;
    }
    if (checking || installing) {
      if (mode === 'scheduled') schedule(60);
      return;
    }
    checking = true;
    const checkButton = $('#settingsCheckUpdate');
    checkButton.disabled = true;
    $('#appUpdateInstall').disabled = true;
    if (manual) settingsStatus('업데이트 확인 중…');
    let focusOffer = false;
    try {
      current = await invoke('check_app_update', { mode });
      checkButton.hidden = !current.enabled;
      if (!current.enabled) return;
      if (current.version !== downloadedVersion) downloadedVersion = null;
      if (manual) {
        dismissedVersion = null;
        settingsStatus(current.version ? '' : '설치 가능한 새 버전이 없습니다.');
      }
      if (current.completed) showCompletion(current.completed);
      else if (!showingCompletion) showOffer();
      const settings = $('#settingsPanel');
      if (manual && current.version && !showingCompletion && settings.open) {
        settings.close();
        focusOffer = true;
      }
      let nextCheck = current.nextCheckIn;
      if (current.downloadOnly && current.version && navigator.onLine &&
          (mode !== 'status' || nextCheck > 0)) {
        if (!await downloadInstaller(current.version)) nextCheck = Math.min(nextCheck || retryAfter, retryAfter);
      }
      schedule(nextCheck);
    } catch (error) {
      if (manual) settingsStatus(errText(error));
      schedule(retryAfter);
    } finally {
      checking = false;
      checkButton.disabled = installing;
      const action = $('#appUpdateInstall');
      action.disabled = installing;
      if (focusOffer) action.focus({ preventScroll: true });
    }
  }

  async function install() {
    const version = current?.version;
    if (!version || checking || installing) return;
    installing = true;
    $('#settingsCheckUpdate').disabled = true;
    $('#appUpdateActions').hidden = true;
    const status = $('#appUpdateStatus');
    const progress = $('#appUpdateProgress');
    let handedOff = false;
    try {
      if (downloadedVersion !== version) {
        await invoke('download_app_update', { version, progress: downloadProgress() });
        downloadedVersion = version;
      }
      progress.hidden = true;
      status.textContent = '설치 준비 완료';
      let failure;
      handedOff = await Editing.exclusive(async () => {
        try {
          if (!await Tabs.confirmAll(true, true)) return false;
          document.body.inert = true;
          await Tabs.saveSession(true, null, true);
          status.textContent = '설치 중…';
          await invoke('install_app_update', { version });
          return true;
        } catch (error) {
          failure = error;
          document.body.inert = false;
          return false;
        }
      });
      if (failure) throw failure;
      if (!handedOff) showOffer('설치 준비 완료', '설치 계속');
    } catch (error) {
      if (error?.code === 'UpdateUnavailable') {
        downloadedVersion = null;
        $('#appUpdate').hidden = true;
        installing = false;
        await check('status');
      } else {
        showOffer(errText(error), '다시 시도');
      }
    } finally {
      if (!handedOff) {
        installing = false;
        $('#settingsCheckUpdate').disabled = checking;
      }
    }
  }

  function init() {
    $('#settingsCheckUpdate').onclick = () => void check('manual');
    $('#appUpdateLater').onclick = () => {
      dismissedVersion = current?.version;
      $('#appUpdate').hidden = true;
    };
    $('#appUpdateInstall').onclick = () => void (current?.downloadOnly ? installerAction() : install());
    $('#appUpdateDone').onclick = () => {
      showingCompletion = false;
      showOffer();
    };
    window.addEventListener('online', () => { if (current?.enabled) void check('scheduled'); });
    window.addEventListener('offline', () => clearTimeout(checkTimer));
    void check('status');
  }

  return { init };
})();
