(function () {
  'use strict';

  var COPIED_MS = 2000;
  var LINKS = {
    'btn-help': 'https://github.com/nasnet-community/nasnet-panel-linux/blob/main/docs/installation.md',
    'btn-telegram': 'https://t.me/joinNASNETGroup',
    'btn-github': 'https://github.com/nasnet-community/nasnet-panel-linux/issues/new',
  };
  var RUN_TITLES = { install: 'Installing', update: 'Updating', uninstall: 'Uninstalling' };
  var DONE_TITLES = { install: 'Installed', update: 'Updated', uninstall: 'Uninstalled' };

  var App = null;
  var keyPath = '';
  var bundlePath = '';
  var trustHostKey = '';
  var askSudo = false;
  var report = null;

  function $(id) {
    return document.getElementById(id);
  }

  function on(id, fn) {
    $(id).addEventListener('click', fn);
  }

  function show(id) {
    $(id).classList.remove('hidden');
  }

  function hide(id) {
    $(id).classList.add('hidden');
  }

  function setText(id, text) {
    $(id).textContent = text || '';
    $(id).classList.toggle('hidden', !text);
  }

  function picked(name) {
    return document.querySelector('input[name="' + name + '"]:checked').value;
  }

  // Wails hands over an Error, and String() would put "Error: " in front.
  function errorText(err) {
    return (err && err.message) || String(err);
  }

  function init() {
    if (!window.go || !window.runtime || !window.go.main) {
      setTimeout(init, 50);
      return;
    }
    App = window.go.main.App;
    bindForm();
    bindReady();
    bindRun();
    Object.keys(LINKS).forEach(function (id) {
      on(id, function () {
        App.OpenURL(LINKS[id]);
      });
    });
    App.AppVersion().then(function (v) {
      $('app-version').textContent = v;
    });
  }

  // ---- The login form ----

  function bindForm() {
    document.querySelectorAll('input[name="auth"]').forEach(function (radio) {
      radio.addEventListener('change', showLoginFields);
    });
    on('btn-pick-key', function () {
      App.SelectKeyFile().then(function (path) {
        if (!path) return;
        keyPath = path;
        $('key-path').textContent = path;
      });
    });
    on('btn-pick-bundle', function () {
      App.SelectBundle().then(function (path) {
        if (!path) return;
        bundlePath = path;
        $('bundle-path').textContent = path;
        document.querySelector('input[name="source"][value="local"]').checked = true;
      });
    });

    // A key accepted or a sudo prompt shown for one machine says nothing about the next.
    $('host').addEventListener('input', forgetMachine);
    $('port').addEventListener('input', forgetMachine);

    on('btn-check', check);
    $('view-form').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') check();
    });
    on('btn-hostkey-ok', function () {
      hide('modal-hostkey');
      trustHostKey = $('hostkey-new').textContent;
      check();
    });
    on('btn-hostkey-no', function () {
      hide('modal-hostkey');
    });
  }

  function forgetMachine() {
    trustHostKey = '';
    askSudo = false;
    showLoginFields();
  }

  function showLoginFields() {
    var key = picked('auth') === 'key';
    $('password-row').classList.toggle('hidden', key);
    $('key-row').classList.toggle('hidden', !key);
    $('sudo-row').classList.toggle('hidden', !askSudo);
  }

  function options() {
    var key = picked('auth') === 'key';
    var port = parseInt($('port').value, 10);
    return {
      host: $('host').value.trim(),
      port: port >= 1 && port <= 65535 ? port : 22,
      user: $('user').value.trim(),
      password: key ? '' : $('password').value,
      keyPath: key ? keyPath : '',
      keyPassphrase: key ? $('passphrase').value : '',
      sudoPassword: askSudo ? $('sudo').value : '',
      postgres: $('postgres').checked,
      source: picked('source'),
      bundlePath: bundlePath,
      trustHostKey: trustHostKey,
    };
  }

  function formProblem(opts) {
    if (!opts.host) return 'Enter the IP address or hostname.';
    if (!opts.user) return 'Enter the user to log in as.';
    if (picked('auth') === 'key' && !opts.keyPath) return 'Pick your private key file.';
    if (opts.source === 'local' && !opts.bundlePath) return 'Pick the offline bundle file.';
    return '';
  }

  function setBusy(busy) {
    $('btn-check').disabled = busy;
    $('btn-check').textContent = busy ? 'Checking the machine...' : 'Continue';
  }

  function check() {
    if ($('btn-check').disabled) return;
    var opts = options();
    var problem = formProblem(opts);
    setText('form-error', problem);
    if (problem) return;
    setBusy(true);
    App.Check(opts)
      .then(function (r) {
        setBusy(false);
        if (r.hostKeyChanged) {
          $('hostkey-old').textContent = r.hostKeyChanged.old;
          $('hostkey-new').textContent = r.hostKeyChanged.new;
          show('modal-hostkey');
        } else if (r.sudo) {
          sudoProblem(r.sudo, opts);
        } else {
          report = r;
          showReady(opts);
        }
      })
      .catch(function (err) {
        setBusy(false);
        setText('form-error', errorText(err));
      });
  }

  function sudoProblem(why, opts) {
    if (why === 'denied') {
      setText(
        'form-error',
        opts.user + " isn't allowed to use sudo. Log in as root or another user.",
      );
      return;
    }
    askSudo = true;
    showLoginFields();
    setText(
      'form-error',
      why === 'wrong'
        ? "That sudo password didn't work."
        : 'Enter the password ' + opts.user + ' uses for sudo.',
    );
    $('sudo').focus();
  }

  // ---- What was found, and what to do with it ----

  function bindReady() {
    on('btn-ready-back', function () {
      hide('view-ready');
      show('view-form');
    });
    on('btn-go', function () {
      start(report.check.installed.state === 'complete' ? 'update' : 'install', '');
    });
    on('btn-uninstall', function () {
      $('save-backup').checked = true;
      $('uninstall-router').classList.toggle('hidden', report.check.installed.role !== 'router');
      show('modal-uninstall');
    });
    on('btn-uninstall-no', function () {
      hide('modal-uninstall');
    });
    on('btn-uninstall-ok', uninstall);
  }

  // What the machine allows: which button to show, and why the others are missing.
  function plan(check) {
    var have = check.installed;
    var router = have.role !== 'vpn-server';
    if (have.state === 'none') {
      return { title: 'Ready to install', go: 'Install', needsClean: true };
    }
    if (have.deploy === 'docker') {
      return {
        title: 'The panel is already installed',
        text: 'It runs in Docker. Update or remove it with the nasnet command on the machine.',
      };
    }
    if (have.state === 'incomplete') {
      return router
        ? {
            title: 'An install was not finished',
            text: 'Resuming keeps the settings and password it already made.',
            go: 'Resume install',
            needsClean: true,
            uninstall: true,
          }
        : {
            title: 'An install was not finished',
            text: 'It was for a VPN server, which this app does not install. Finish it with the nasnet command on the machine.',
            uninstall: true,
          };
    }
    var version = have.version || 'an unknown version';
    if (!have.self_update) {
      return {
        title: 'The panel is already installed',
        text:
          'It is ' +
          version +
          ", which can't be updated from here. Run nasnet on the machine to update it.",
        uninstall: true,
      };
    }
    if (have.version === report.version) {
      return {
        title: 'The panel is up to date',
        text:
          'It runs ' +
          version +
          (picked('source') === 'local' ? ', the same as the bundle.' : ', the newest release.'),
        uninstall: true,
      };
    }
    return {
      title: 'The panel is already installed',
      text:
        'It runs ' +
        version +
        '. The update backs up the database first, and puts this version back if the new one does not start. The panel is down for about a minute.',
      go: 'Update to ' + report.version,
      uninstall: true,
    };
  }

  function showReady(opts) {
    var check = report.check;
    var p = plan(check);
    var blocked = !!p.needsClean && (check.problems || []).length > 0;
    var cloud = !!p.needsClean && !blocked && !!check.cloud;

    // On a clean machine there is nothing to choose, so the install starts right away.
    if (check.installed.state === 'none' && !blocked && !cloud) {
      start('install', '');
      return;
    }

    $('ready-title').textContent = blocked ? "This machine can't be a router yet" : p.title;
    setText('ready-text', p.text);
    facts($('ready-facts'), opts, check);
    setText(
      'ready-problems',
      blocked
        ? check.problems
            .map(function (item) {
              return item.message;
            })
            .join('\n')
        : '',
    );
    setText(
      'ready-warning',
      cloud
        ? 'This looks like a cloud server: ' +
            check.cloud +
            '. A router takes over the network of the machine, which can cut off a rented server.'
        : '',
    );
    notes(p, check, blocked);

    $('btn-go').textContent = cloud ? p.go + ' anyway' : p.go || '';
    $('btn-go').classList.toggle('hidden', !p.go || blocked);
    $('btn-uninstall').classList.toggle('hidden', !p.uninstall);
    hide('view-form');
    show('view-ready');
  }

  function facts(el, opts, check) {
    var list = [opts.host, check.os.name, check.arch];
    if (check.free_mb > 0) list.push(Math.round(check.free_mb / 1024) + ' GB free');
    if (check.installed.version) list.push('Panel ' + check.installed.version);
    el.textContent = '';
    list.filter(Boolean).forEach(function (text) {
      var span = document.createElement('span');
      span.textContent = text;
      el.appendChild(span);
    });
  }

  function notes(p, check, blocked) {
    var list = [];
    if (p.go && !blocked) {
      if (p.needsClean) {
        list.push('Installs ' + (report.version ? 'NasNet Panel ' + report.version : 'the panel') + '.');
        if (check.packages.missing && check.packages.missing.length) {
          list.push('Adds system packages: ' + check.packages.missing.join(', ') + '.');
        }
        list.push('Stops dnsmasq, hostapd and iwd so the panel can run them.');
      }
      if (report.upload) list.push('Uploads the files from this computer, about 140 MB.');
    }
    var el = $('ready-notes');
    el.textContent = '';
    list.forEach(function (text) {
      var li = document.createElement('li');
      li.textContent = text;
      el.appendChild(li);
    });
  }

  function uninstall() {
    var save = $('save-backup').checked;
    var path = save ? App.SelectBackupPath(options().host) : Promise.resolve('');
    path
      .then(function (chosen) {
        // Closing the save dialog means "not yet", not "skip the backup".
        if (save && !chosen) return;
        hide('modal-uninstall');
        start('uninstall', chosen);
      })
      .catch(function (err) {
        hide('modal-uninstall');
        setText('ready-problems', errorText(err));
      });
  }

  // ---- The run ----

  function bindRun() {
    on('btn-cancel', function () {
      App.CancelRun();
    });
    on('btn-back', backToForm);
    on('btn-again', backToForm);
    on('btn-copy-log', function () {
      copy($('log').textContent, $('copy-log-label'));
    });

    var events = window.runtime.EventsOn;
    events('install:step', function (data) {
      setStep(data.id, data.status, data.detail);
    });
    events('install:log', function (line) {
      var log = $('log');
      log.textContent += line + '\n';
      log.scrollTop = log.scrollHeight;
    });
    events('install:progress', function (data) {
      var li = $('step-' + data.id);
      if (!li) return;
      var bar = li.querySelector('.step-bar');
      bar.classList.remove('hidden');
      bar.firstElementChild.style.width = Math.min(100, data.percent).toFixed(1) + '%';
      if (data.detail) setDetail(li, data.detail);
    });
    // Stopping halfway through apt leaves the machine's packages broken.
    events('install:cancelable', function (data) {
      $('btn-cancel').classList.toggle('hidden', !data.value);
    });
    events('install:done', showDone);
    events('install:error', showRunError);
  }

  function start(action, backupPath) {
    var opts = options();
    // What is on the machine decides the engine, not the checkbox.
    if (report.check.installed.state !== 'none') {
      opts.postgres = report.check.installed.database === 'postgres';
    }
    var began = false;
    $('btn-go').disabled = true;
    $('btn-check').disabled = true;
    App.Steps(opts, action, backupPath, report.upload)
      .then(function (steps) {
        showRun(action, steps);
        facts($('run-facts'), opts, report.check);
        began = true;
        return App.Start(opts, action, backupPath, report.upload);
      })
      .catch(function (err) {
        if (began) showRunError(errorText(err));
        else setText($('view-form').classList.contains('hidden') ? 'ready-problems' : 'form-error', errorText(err));
      })
      .then(function () {
        $('btn-go').disabled = false;
        $('btn-check').disabled = false;
      });
  }

  function showRun(action, steps) {
    $('run-title').textContent = RUN_TITLES[action];
    var list = $('steps');
    list.textContent = '';
    steps.forEach(function (s) {
      var li = document.createElement('li');
      li.id = 'step-' + s.id;
      li.className = 'pending';
      li.innerHTML =
        '<div class="step-main">' +
        '<span class="step-icon"></span>' +
        '<span class="step-title"></span>' +
        '</div>' +
        '<div class="step-bar hidden"><div></div></div>' +
        '<div class="step-detail hidden"></div>';
      li.querySelector('.step-title').textContent = s.title;
      list.appendChild(li);
    });
    $('log').textContent = '';
    hide('run-error');
    hide('done');
    hide('btn-back');
    show('btn-cancel');
    hide('view-form');
    hide('view-ready');
    show('view-run');
  }

  function backToForm() {
    hide('view-run');
    show('view-form');
  }

  function setDetail(li, text) {
    var el = li.querySelector('.step-detail');
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function setStep(id, status, detail) {
    var li = $('step-' + id);
    if (!li) return;
    li.className = status;
    li.querySelector('.step-icon').textContent =
      { success: '✓', failed: '✗', skipped: '–' }[status] || '';
    if (detail) setDetail(li, detail);
    if (status !== 'running') li.querySelector('.step-bar').classList.add('hidden');
  }

  function showRunError(message) {
    if (!document.querySelector('#steps li.failed')) setText('run-error', message);
    hide('btn-cancel');
    show('btn-back');
  }

  function showDone(data) {
    hide('btn-cancel');
    $('done-title').textContent = DONE_TITLES[data.action];
    $('done-note').textContent = data.note || '';

    var link = $('done-link');
    link.textContent = '';
    if (data.url) {
      var btn = document.createElement('button');
      btn.textContent = data.url;
      btn.addEventListener('click', function () {
        App.OpenURL(data.url);
      });
      link.appendChild(btn);
    }
    link.classList.toggle('hidden', !data.url);
    setText('done-unreachable', data.unreachable ? unreachableText(data.url) : '');

    var login = $('done-login');
    login.textContent = '';
    login.classList.toggle('hidden', !data.login);
    if (data.login) {
      addRow(login, 'Username', data.login.username);
      if (data.login.password) addRow(login, 'Password', data.login.password);
      else
        addRow(
          login,
          'Password',
          'Unchanged. It is in ' + data.login.credentialsFile + ' on the machine.',
          true,
        );
    }
    setText('done-foot', footText(data));
    show('done');
  }

  function footText(data) {
    if (data.action === 'uninstall') {
      return [
        data.savedTo &&
          'Database and settings saved to ' +
            data.savedTo +
            '. The file holds secrets, so keep it private.',
        data.keptIn && 'The data is also on the machine, in ' + data.keptIn + '.',
      ]
        .filter(Boolean)
        .join(' ');
    }
    // no fingerprint means a real certificate, and no warning
    return data.fingerprint
      ? 'Your browser will warn you on the first visit, because the panel made its own certificate. Continue past the warning.'
      : '';
  }

  function unreachableText(link) {
    var url = new URL(link);
    var port = url.port || (url.protocol === 'http:' ? '80' : '443');
    return (
      "This computer can't reach the panel at this address. If you connect through port forwarding, forward port " +
      port +
      ' too. Otherwise, check that this computer and the router are on the same network.'
    );
  }

  function addRow(list, name, value, plain) {
    var dt = document.createElement('dt');
    dt.textContent = name;
    var dd = document.createElement('dd');
    var text = document.createElement('span');
    if (!plain) text.className = 'value';
    text.textContent = value;
    dd.appendChild(text);
    if (!plain) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'small';
      btn.textContent = 'Copy';
      btn.addEventListener('click', function () {
        copy(value, btn);
      });
      dd.appendChild(btn);
    }
    list.appendChild(dt);
    list.appendChild(dd);
  }

  function copy(text, label) {
    Promise.resolve(window.runtime.ClipboardSetText(text))
      .then(function (ok) {
        label.textContent = ok === false ? 'Copy failed' : 'Copied';
      })
      .catch(function () {
        label.textContent = 'Copy failed';
      })
      .then(function () {
        clearTimeout(label.resetTimer);
        label.resetTimer = setTimeout(function () {
          label.textContent = 'Copy';
        }, COPIED_MS);
      });
  }

  init();
})();
