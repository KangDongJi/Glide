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

  function showOffer(message = restartNotice, action = '지금 업데이트') {
    const panel = $('#appUpdate');
    const version = current?.version;
    if (!version || version === dismissedVersion) {
      panel.hidden = true;
      return;
    }
    $('#appUpdateTitle').textContent = `새 버전 v${version}`;
    $('#appUpdateStatus').textContent = message;
    $('#appUpdateProgress').hidden = true;
    $('#appUpdateActions').hidden = false;
    $('#appUpdateLater').hidden = false;
    $('#appUpdateInstall').hidden = false;
    $('#appUpdateInstall').textContent = action;
    $('#appUpdateDone').hidden = true;
    panel.hidden = false;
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
      schedule(current.nextCheckIn);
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
    const bar = $('#appUpdateBar');
    const percent = $('#appUpdatePercent');
    let handedOff = false;
    try {
      if (downloadedVersion !== version) {
        bar.removeAttribute('value');
        percent.textContent = '';
        progress.hidden = false;
        status.textContent = '다운로드 중…';
        const channel = new T.core.Channel();
        channel.onmessage = (value) => {
          if (progress.hidden) return;
          bar.value = value;
          percent.textContent = `${value}%`;
        };
        await invoke('download_app_update', { version, progress: channel });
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
    $('#appUpdateInstall').onclick = () => void install();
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
