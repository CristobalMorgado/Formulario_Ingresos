/* ============================================================
   Billetera.JS — Control de Finanzas Personales
   Aplicación principal (Vanilla JS)
   ============================================================ */

(function () {
  'use strict';

  // ============================================================
  // CONSTANTS
  // ============================================================
  var STORAGE_KEY = 'myMoneyData';
  var MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

  var DEFAULT_INCOME_CATS = ['Sueldo', 'Otros'];
  var DEFAULT_EXPENSE_CATS = ['Servicios Básicos', 'Varios'];

  // Regex para validación de texto: letras, números, espacios y caracteres especiales del español
  var VALID_TEXT_REGEX = /^[a-zA-Z0-9\s.,\-ñÑáéíóúÁÉÍÓÚ]+$/;
  var VALID_NAME_REGEX = /^[a-zA-Z0-9\s.\-ñÑáéíóúÁÉÍÓÚüÜ]+$/;

  // URL base del backend Node.js
  // Vacío = rutas relativas → funciona cuando Node.js sirve el frontend
  var API_BASE = '';

  // Token JWT de sesión
  var AUTH_TOKEN = null;
  var AUTH_STORAGE_KEY = 'billeteraJsAuth';
  var AUTH_NOTICE_KEY  = 'billeteraAuthNotice';

  /**
   * Devuelve los headers necesarios para las peticiones autenticadas.
   */
  function authHeaders(extra) {
    var headers = { 'Content-Type': 'application/json' };
    if (AUTH_TOKEN) headers['Authorization'] = 'Bearer ' + AUTH_TOKEN;
    if (extra) {
      for (var k in extra) headers[k] = extra[k];
    }
    return headers;
  }

  /**
   * Fetch con autenticación. Si recibe 401 por sesión inválida/revocada/desactivada,
   * guarda el motivo y cierra la sesión automáticamente.
   */
  function authFetch(url, options) {
    options = options || {};
    var allowPassword401 = options.allowPassword401 === true;
    var fetchOpts = {};
    for (var k in options) {
      if (k !== 'allowPassword401') fetchOpts[k] = options[k];
    }
    fetchOpts.headers = authHeaders(options.headers);

    return fetch(API_BASE + url, fetchOpts).then(function (res) {
      if (res.status === 401) {
        return res.clone().json().catch(function () { return {}; }).then(function (data) {
          var code = data && data.code ? data.code : '';
          var esErrorSesion = !allowPassword401 ||
            code === 'TOKEN_REVOKED' ||
            code === 'ACCOUNT_DISABLED' ||
            code === 'ACCOUNT_NOT_FOUND';

          if (esErrorSesion) {
            if (data && data.error) {
              try { sessionStorage.setItem(AUTH_NOTICE_KEY, data.error); } catch (e) { /* ignorar */ }
            }
            logout();
            throw new Error(data.error || 'Sesión expirada');
          }
          return res;
        });
      }
      return res;
    });
  }

  // ============================================================
  // UI HELPERS: OJO HOLD-TO-REVEAL & BARRA DE PROGRESO EN BOTÓN
  // ============================================================

  var globalPasswordGuardsBound = false;

  function hideAllPasswords(root) {
    var scope = root || document;
    var toggles = scope.querySelectorAll('[data-password-toggle]');
    toggles.forEach(function (btn) {
      var targetId = btn.getAttribute('data-password-toggle');
      var input = targetId ? document.getElementById(targetId) : null;
      if (input && input.type !== 'password') input.type = 'password';
      btn.classList.remove('password-field__toggle--active');
      btn.setAttribute('aria-pressed', 'false');
    });
  }

  function ensureGlobalPasswordGuards() {
    if (globalPasswordGuardsBound) return;
    globalPasswordGuardsBound = true;

    function releaseAll() {
      hideAllPasswords(document);
    }

    window.addEventListener('pointerup', releaseAll);
    window.addEventListener('pointercancel', releaseAll);
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) releaseAll();
    });
  }

  /**
   * Activa el comportamiento "mantener presionado para ver" en todos los botones
   * [data-password-toggle] dentro del contenedor indicado.
   * Si el usuario suelta el botón o sale de él, la contraseña vuelve a ocultarse al instante.
   */
  function bindPasswordHoldReveal(root) {
    ensureGlobalPasswordGuards();
    var scope = root || document;
    var toggles = scope.querySelectorAll('[data-password-toggle]');

    toggles.forEach(function (btn) {
      if (btn.getAttribute('data-hold-bound') === 'true') return;
      btn.setAttribute('data-hold-bound', 'true');

      var targetId = btn.getAttribute('data-password-toggle');

      function getInput() {
        return targetId ? document.getElementById(targetId) : null;
      }

      function showPassword() {
        var input = getInput();
        if (!input) return;
        input.type = 'text';
        btn.classList.add('password-field__toggle--active');
        btn.setAttribute('aria-pressed', 'true');
      }

      function hidePassword() {
        var input = getInput();
        if (input && input.type !== 'password') {
          input.type = 'password';
        }
        btn.classList.remove('password-field__toggle--active');
        btn.setAttribute('aria-pressed', 'false');
      }

      btn.addEventListener('pointerdown', function (e) {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        showPassword();
      });

      btn.addEventListener('pointerup', hidePassword);
      btn.addEventListener('pointerleave', hidePassword);
      btn.addEventListener('pointercancel', hidePassword);
      btn.addEventListener('blur', hidePassword);
      btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });

      // Accesibilidad por teclado: solo visible mientras se mantiene Espacio o Enter
      btn.addEventListener('keydown', function (e) {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          showPassword();
        }
      });

      btn.addEventListener('keyup', function (e) {
        if (e.key === ' ' || e.key === 'Enter') {
          hidePassword();
        }
      });
    });
  }

  /**
   * Crea programáticamente un campo de contraseña (.password-field) con botón ojo
   * "mantener presionado para ver", usando DOM seguro sin innerHTML.
   */
  function createPasswordFieldNode(opts) {
    var wrap = document.createElement('div');
    wrap.className = 'password-field';

    var input = document.createElement('input');
    input.className = 'form-input password-field__input';
    input.type = 'password';
    input.id = opts.id;
    input.placeholder = opts.placeholder || '••••••••';
    input.autocomplete = opts.autocomplete || 'new-password';
    if (opts.required !== false) input.required = true;
    if (opts.minLength) input.minLength = opts.minLength;
    input.maxLength = opts.maxLength || 72;

    var btn = document.createElement('button');
    btn.className = 'password-field__toggle';
    btn.type = 'button';
    btn.setAttribute('data-password-toggle', opts.id);
    btn.setAttribute('aria-label', 'Mantén presionado para ver la contraseña');
    btn.setAttribute('aria-pressed', 'false');
    btn.title = 'Mantén presionado para ver la contraseña';

    var svgNS = 'http://www.w3.org/2000/svg';

    function makeSvg(cls, paths) {
      var svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'password-field__icon ' + cls);
      svg.setAttribute('width', '18');
      svg.setAttribute('height', '18');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      paths.forEach(function (spec) {
        var el = document.createElementNS(svgNS, spec.tag);
        for (var attr in spec.attrs) el.setAttribute(attr, spec.attrs[attr]);
        svg.appendChild(el);
      });
      return svg;
    }

    btn.appendChild(makeSvg('password-field__icon--hidden', [
      { tag: 'path', attrs: { d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94' } },
      { tag: 'path', attrs: { d: 'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19' } },
      { tag: 'line', attrs: { x1: '1', y1: '1', x2: '23', y2: '23' } },
      { tag: 'path', attrs: { d: 'M14.12 14.12a3 3 0 1 1-4.24-4.24' } }
    ]));

    btn.appendChild(makeSvg('password-field__icon--visible', [
      { tag: 'path', attrs: { d: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' } },
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '3' } }
    ]));

    wrap.appendChild(input);
    wrap.appendChild(btn);
    return { wrap: wrap, input: input, button: btn };
  }

  /**
   * Controla la barra de carga integrada dentro de un botón (.btn--progress).
   * Un tono más oscuro llena el botón progresivamente mientras autentica y carga datos.
   */
  function createButtonProgress(btn, defaultLabel) {
    var fillEl  = btn ? btn.querySelector('.btn__progress-fill') : null;
    var labelEl = btn ? btn.querySelector('.btn__progress-label') : null;
    var currentPct = 0;
    var ceilingPct = 52;
    var creepTimer = null;
    var slowTimer  = null;
    var active     = false;

    function applyWidth(pct) {
      currentPct = Math.max(0, Math.min(100, pct));
      if (fillEl) {
        fillEl.style.width = currentPct.toFixed(1) + '%';
      }
    }

    function setLabel(text) {
      if (labelEl) {
        labelEl.textContent = text;
      } else if (btn) {
        btn.textContent = text;
      }
    }

    function clearTimers() {
      if (creepTimer) { clearInterval(creepTimer); creepTimer = null; }
      if (slowTimer)  { clearTimeout(slowTimer); slowTimer = null; }
    }

    return {
      start: function (initialLabel) {
        if (!btn) return;
        clearTimers();
        active = true;
        ceilingPct = 52;
        btn.disabled = true;
        btn.classList.add('btn--loading');
        setLabel(initialLabel || 'Ingresando...');
        applyWidth(10);

        // Avance suave asintótico para reflejar espera real sin congelarse
        creepTimer = setInterval(function () {
          if (!active) return;
          if (currentPct < ceilingPct) {
            var remaining = ceilingPct - currentPct;
            var step = Math.max(0.6, remaining * 0.14);
            applyWidth(Math.min(ceilingPct, currentPct + step));
          }
        }, 180);

        // Si el servidor en Render tarda más de 4 s en responder, informar al usuario
        slowTimer = setTimeout(function () {
          if (!active || currentPct >= 66) return;
          ceilingPct = 66;
          setLabel('Despertando servidor...');
        }, 4000);
      },

      advanceTo: function (pct, label, newCeiling) {
        if (!active) return;
        if (typeof newCeiling === 'number' && newCeiling > ceilingPct) {
          ceilingPct = newCeiling;
        }
        if (typeof pct === 'number' && pct > currentPct) {
          applyWidth(pct);
        }
        if (label) setLabel(label);
      },

      complete: function (doneLabel, onDone) {
        clearTimers();
        if (!btn) {
          if (onDone) onDone();
          return;
        }
        setLabel(doneLabel || '¡Listo!');
        applyWidth(100);
        setTimeout(function () {
          active = false;
          if (onDone) onDone();
          // Restaurar estado limpio del botón cuando ya se ocultó el login
          setTimeout(function () {
            btn.classList.remove('btn--loading');
            btn.disabled = false;
            setLabel(defaultLabel);
            applyWidth(0);
          }, 120);
        }, 260);
      },

      reset: function () {
        clearTimers();
        active = false;
        if (!btn) return;
        btn.classList.remove('btn--loading');
        btn.disabled = false;
        setLabel(defaultLabel);
        applyWidth(0);
      }
    };
  }

  // ============================================================
  // AUTENTICACIÓN (Login / Registro / Logout)
  // ============================================================

  function setupAuth() {
    var authScreen    = document.getElementById('authScreen');
    var tabLogin      = document.getElementById('tabLogin');
    var tabRegister   = document.getElementById('tabRegister');
    var loginForm     = document.getElementById('loginForm');
    var registerForm  = document.getElementById('registerForm');
    var loginError    = document.getElementById('loginError');
    var registerError = document.getElementById('registerError');
    var logoutBtn     = document.getElementById('logoutBtn');
    var loginProgress    = createButtonProgress(document.getElementById('loginBtn'), 'Iniciar Sesión');
    var registerProgress = createButtonProgress(document.getElementById('registerBtn'), 'Crear Cuenta');

    // Activar ojo "mantener presionado" en todos los campos de contraseña del login/registro
    bindPasswordHoldReveal(authScreen);

    // Mostrar aviso de sesión cerrada (ej. cuenta desactivada o clave modificada)
    try {
      var authNotice = sessionStorage.getItem(AUTH_NOTICE_KEY);
      if (authNotice) {
        sessionStorage.removeItem(AUTH_NOTICE_KEY);
        loginError.textContent = authNotice;
        loginError.removeAttribute('hidden');
      }
    } catch (e) { /* ignorar */ }

    // Tabs
    tabLogin.addEventListener('click', function () {
      hideAllPasswords(authScreen);
      tabLogin.classList.add('auth-tab--active');
      tabRegister.classList.remove('auth-tab--active');
      loginForm.removeAttribute('hidden');
      registerForm.setAttribute('hidden', '');
      loginError.setAttribute('hidden', '');
    });

    tabRegister.addEventListener('click', function () {
      hideAllPasswords(authScreen);
      tabRegister.classList.add('auth-tab--active');
      tabLogin.classList.remove('auth-tab--active');
      registerForm.removeAttribute('hidden');
      loginForm.setAttribute('hidden', '');
      registerError.setAttribute('hidden', '');
    });

    // Login
    loginForm.addEventListener('submit', function (e) {
      e.preventDefault();
      hideAllPasswords(authScreen);

      var email    = document.getElementById('loginEmail').value.trim();
      var password = document.getElementById('loginPassword').value;

      loginError.setAttribute('hidden', '');
      loginProgress.start('Verificando credenciales...');

      fetch(API_BASE + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, password: password })
      })
        .then(function (res) {
          return res.json()
            .catch(function () { return {}; })
            .then(function (data) { return { ok: res.ok, data: data }; });
        })
        .then(function (result) {
          if (!result.ok) {
            loginError.textContent = result.data.error || 'Error al iniciar sesión';
            loginError.removeAttribute('hidden');
            loginProgress.reset();
            return;
          }
          loginProgress.advanceTo(68, 'Cargando tus finanzas...', 92);
          onLoginSuccess(result.data, loginProgress, loginError);
        })
        .catch(function () {
          loginError.textContent = 'No se pudo conectar con el servidor';
          loginError.removeAttribute('hidden');
          loginProgress.reset();
        });
    });

    // Registro
    registerForm.addEventListener('submit', function (e) {
      e.preventDefault();
      hideAllPasswords(authScreen);

      var nombre          = document.getElementById('regName').value.trim();
      var email           = document.getElementById('regEmail').value.trim();
      var password        = document.getElementById('regPassword').value;
      var passwordConfirm = document.getElementById('regPasswordConfirm').value;

      registerError.setAttribute('hidden', '');

      if (nombre.length < 2 || nombre.length > 50 || !VALID_NAME_REGEX.test(nombre)) {
        registerError.textContent = 'El nombre debe tener entre 2 y 50 caracteres válidos';
        registerError.removeAttribute('hidden');
        return;
      }

      if (password.length < 8 || password.length > 72) {
        registerError.textContent = 'La contraseña debe tener entre 8 y 72 caracteres';
        registerError.removeAttribute('hidden');
        return;
      }

      if (password !== passwordConfirm) {
        registerError.textContent = 'Las contraseñas no coinciden';
        registerError.removeAttribute('hidden');
        return;
      }

      registerProgress.start('Creando tu cuenta...');

      fetch(API_BASE + '/api/auth/registro', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre: nombre, email: email, password: password })
      })
        .then(function (res) {
          return res.json()
            .catch(function () { return {}; })
            .then(function (data) { return { ok: res.ok, data: data }; });
        })
        .then(function (result) {
          if (!result.ok) {
            registerError.textContent = result.data.error || 'Error al crear la cuenta';
            registerError.removeAttribute('hidden');
            registerProgress.reset();
            return;
          }
          registerProgress.advanceTo(68, 'Preparando tu billetera...', 92);
          onLoginSuccess(result.data, registerProgress, registerError);
        })
        .catch(function () {
          registerError.textContent = 'No se pudo conectar con el servidor';
          registerError.removeAttribute('hidden');
          registerProgress.reset();
        });
    });

    // Recuperar contraseña (flujo en 3 pasos con código de 6 dígitos)
    var forgotBtn = document.getElementById('forgotPasswordBtn');
    if (forgotBtn) {
      forgotBtn.addEventListener('click', function () {
        hideAllPasswords(authScreen);
        openPasswordRecoveryModal();
      });
    }

    // Logout
    logoutBtn.addEventListener('click', function () {
      if (confirm('¿Cerrar sesión?')) logout();
    });
  }

  // ============================================================
  // RECUPERACIÓN DE CONTRASEÑA EN 3 PASOS (CORREO -> 6 DÍGITOS -> NUEVA CLAVE)
  // ============================================================

  var RECOVERY_RESEND_TIMER = null;

  function clearRecoveryTimer() {
    if (RECOVERY_RESEND_TIMER) {
      clearInterval(RECOVERY_RESEND_TIMER);
      RECOVERY_RESEND_TIMER = null;
    }
  }

  function openPasswordRecoveryModal() {
    var loginEmailInput = document.getElementById('loginEmail');
    var recoveryEmail = loginEmailInput ? loginEmailInput.value.trim() : '';
    var resetToken = '';

    function buildStepIndicator(currentStep) {
      var bar = document.createElement('div');
      bar.className = 'recovery-steps';
      [
        { num: 1, text: '1. Correo' },
        { num: 2, text: '2. Código' },
        { num: 3, text: '3. Nueva clave' }
      ].forEach(function (st) {
        var pill = document.createElement('div');
        pill.className = 'recovery-step';
        if (currentStep > st.num) pill.classList.add('recovery-step--done');
        else if (currentStep === st.num) pill.classList.add('recovery-step--active');
        pill.textContent = st.text;
        bar.appendChild(pill);
      });
      return bar;
    }

    // PASO 1: Ingresar correo completo
    function renderStep1Email() {
      clearRecoveryTimer();
      var box = document.createElement('div');
      box.appendChild(buildStepIndicator(1));

      var heading = document.createElement('p');
      heading.className = 'recovery-heading';
      heading.textContent = 'Por favor escriba el correo completo y presione Recuperar contraseña';

      var desc = document.createElement('p');
      desc.className = 'recovery-desc';
      desc.textContent = 'Te enviaremos un código de verificación de 6 dígitos a tu correo electrónico para confirmar tu identidad.';

      var alertEl = document.createElement('div');
      alertEl.className = 'profile-alert';
      alertEl.setAttribute('hidden', '');

      var form = document.createElement('form');

      var grp = document.createElement('div');
      grp.className = 'form-group';
      var lbl = document.createElement('label');
      lbl.className = 'form-label';
      lbl.setAttribute('for', 'recEmailInput');
      lbl.textContent = 'Correo electrónico';
      var input = document.createElement('input');
      input.className = 'form-input';
      input.type = 'email';
      input.id = 'recEmailInput';
      input.placeholder = 'tu@email.com';
      input.value = recoveryEmail;
      input.maxLength = 254;
      input.required = true;
      input.autocomplete = 'email';
      grp.appendChild(lbl);
      grp.appendChild(input);

      var actions = document.createElement('div');
      actions.className = 'form-actions';
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn--ghost';
      cancelBtn.textContent = 'Cancelar';
      cancelBtn.addEventListener('click', function () { closeModal(false); });

      var submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn btn--primary';
      submitBtn.textContent = 'Recuperar contraseña';

      actions.appendChild(cancelBtn);
      actions.appendChild(submitBtn);
      form.appendChild(grp);
      form.appendChild(actions);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        clearInlineAlert(alertEl);
        var emailVal = input.value.trim().toLowerCase();
        if (!emailVal || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailVal)) {
          setInlineAlert(alertEl, 'error', 'Por favor ingresa un correo electrónico completo y válido.');
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Enviando código...';

        fetch(API_BASE + '/api/auth/recuperar-password/solicitar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: emailVal })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
          })
          .then(function (result) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Recuperar contraseña';
            if (!result.ok) {
              setInlineAlert(alertEl, 'error', result.data.error || 'No se pudo procesar la solicitud.');
              return;
            }
            recoveryEmail = emailVal;
            renderStep2Code(result.data.mensaje);
          })
          .catch(function () {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Recuperar contraseña';
            setInlineAlert(alertEl, 'error', 'No se pudo conectar con el servidor.');
          });
      });

      box.appendChild(heading);
      box.appendChild(desc);
      box.appendChild(alertEl);
      box.appendChild(form);

      openModal('Recuperar Contraseña', box);
      setTimeout(function () { input.focus(); }, 60);
    }

    // PASO 2: Ingresar los 6 dígitos enviados al correo
    function renderStep2Code(infoMessage) {
      clearRecoveryTimer();
      var box = document.createElement('div');
      box.appendChild(buildStepIndicator(2));

      var heading = document.createElement('p');
      heading.className = 'recovery-heading';
      heading.textContent = 'Ingrese los 6 dígitos enviados a su correo';

      var desc = document.createElement('p');
      desc.className = 'recovery-desc';
      desc.appendChild(document.createTextNode(infoMessage || 'Revisa tu bandeja de entrada (o spam) en '));
      if (!infoMessage) {
        var emStrong = document.createElement('strong');
        emStrong.textContent = recoveryEmail;
        desc.appendChild(emStrong);
        desc.appendChild(document.createTextNode('.'));
      } else {
        desc.appendChild(document.createTextNode(' Correo indicado: '));
        var emStrong2 = document.createElement('strong');
        emStrong2.textContent = recoveryEmail;
        desc.appendChild(emStrong2);
        desc.appendChild(document.createTextNode('.'));
      }

      var alertEl = document.createElement('div');
      alertEl.className = 'profile-alert';
      alertEl.setAttribute('hidden', '');

      var form = document.createElement('form');

      var grp = document.createElement('div');
      grp.className = 'form-group';
      var lbl = document.createElement('label');
      lbl.className = 'form-label';
      lbl.setAttribute('for', 'recOtpInput');
      lbl.textContent = 'Código de 6 dígitos';
      var otpInput = document.createElement('input');
      otpInput.className = 'form-input recovery-otp-input';
      otpInput.type = 'text';
      otpInput.id = 'recOtpInput';
      otpInput.inputMode = 'numeric';
      otpInput.autocomplete = 'one-time-code';
      otpInput.placeholder = '000000';
      otpInput.maxLength = 6;
      otpInput.required = true;
      otpInput.addEventListener('input', function () {
        this.value = this.value.replace(/\D/g, '').slice(0, 6);
      });
      grp.appendChild(lbl);
      grp.appendChild(otpInput);

      var resendRow = document.createElement('div');
      resendRow.className = 'recovery-resend-row';
      var resendHint = document.createElement('span');
      resendHint.textContent = '¿No llegó el correo?';
      var resendBtn = document.createElement('button');
      resendBtn.type = 'button';
      resendBtn.className = 'recovery-link-btn';
      resendRow.appendChild(resendHint);
      resendRow.appendChild(resendBtn);

      var secondsLeft = 60;
      function updateResendState() {
        if (secondsLeft > 0) {
          resendBtn.disabled = true;
          resendBtn.textContent = 'Reenviar código (' + secondsLeft + 's)';
        } else {
          resendBtn.disabled = false;
          resendBtn.textContent = 'Reenviar código';
          clearRecoveryTimer();
        }
      }
      updateResendState();
      RECOVERY_RESEND_TIMER = setInterval(function () {
        secondsLeft -= 1;
        updateResendState();
      }, 1000);

      resendBtn.addEventListener('click', function () {
        if (resendBtn.disabled) return;
        clearInlineAlert(alertEl);
        resendBtn.disabled = true;
        resendBtn.textContent = 'Reenviando...';

        fetch(API_BASE + '/api/auth/recuperar-password/solicitar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: recoveryEmail })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
          })
          .then(function (result) {
            if (!result.ok) {
              setInlineAlert(alertEl, 'error', result.data.error || 'No se pudo reenviar el código.');
              resendBtn.disabled = false;
              resendBtn.textContent = 'Reenviar código';
              return;
            }
            setInlineAlert(alertEl, 'success', 'Si la cuenta existe, enviamos un nuevo código de 6 dígitos.');
            secondsLeft = 60;
            updateResendState();
            clearRecoveryTimer();
            RECOVERY_RESEND_TIMER = setInterval(function () {
              secondsLeft -= 1;
              updateResendState();
            }, 1000);
          })
          .catch(function () {
            setInlineAlert(alertEl, 'error', 'No se pudo conectar con el servidor.');
            resendBtn.disabled = false;
            resendBtn.textContent = 'Reenviar código';
          });
      });

      var actions = document.createElement('div');
      actions.className = 'form-actions';
      var backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btn btn--ghost';
      backBtn.textContent = 'Cambiar correo';
      backBtn.addEventListener('click', renderStep1Email);

      var verifyBtn = document.createElement('button');
      verifyBtn.type = 'submit';
      verifyBtn.className = 'btn btn--primary';
      verifyBtn.textContent = 'Verificar código';

      actions.appendChild(backBtn);
      actions.appendChild(verifyBtn);
      form.appendChild(grp);
      form.appendChild(resendRow);
      form.appendChild(actions);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        clearInlineAlert(alertEl);
        var codeVal = otpInput.value.replace(/\D/g, '');
        if (codeVal.length !== 6) {
          setInlineAlert(alertEl, 'error', 'Debes ingresar los 6 dígitos numéricos enviados a tu correo.');
          otpInput.focus();
          return;
        }

        verifyBtn.disabled = true;
        verifyBtn.textContent = 'Verificando...';

        fetch(API_BASE + '/api/auth/recuperar-password/verificar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: recoveryEmail, codigo: codeVal })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
          })
          .then(function (result) {
            verifyBtn.disabled = false;
            verifyBtn.textContent = 'Verificar código';
            if (!result.ok || !result.data.resetToken) {
              setInlineAlert(alertEl, 'error', result.data.error || 'Código inválido o expirado.');
              otpInput.select();
              return;
            }
            resetToken = result.data.resetToken;
            renderStep3NewPassword();
          })
          .catch(function () {
            verifyBtn.disabled = false;
            verifyBtn.textContent = 'Verificar código';
            setInlineAlert(alertEl, 'error', 'No se pudo conectar con el servidor.');
          });
      });

      box.appendChild(heading);
      box.appendChild(desc);
      box.appendChild(alertEl);
      box.appendChild(form);

      openModal('Verificar Código', box);
      setTimeout(function () { otpInput.focus(); }, 60);
    }

    // PASO 3: Ingresar la nueva contraseña
    function renderStep3NewPassword() {
      clearRecoveryTimer();
      var box = document.createElement('div');
      box.appendChild(buildStepIndicator(3));

      var heading = document.createElement('p');
      heading.className = 'recovery-heading';
      heading.textContent = 'Ingrese su nueva contraseña';

      var desc = document.createElement('p');
      desc.className = 'recovery-desc';
      desc.textContent = 'Código aprobado. Crea una nueva contraseña segura de al menos 8 caracteres.';

      var alertEl = document.createElement('div');
      alertEl.className = 'profile-alert';
      alertEl.setAttribute('hidden', '');

      var form = document.createElement('form');

      var fNew = createPasswordFieldNode({
        id: 'recNewPass',
        placeholder: 'Mínimo 8 caracteres',
        autocomplete: 'new-password',
        minLength: 8
      });
      var fConf = createPasswordFieldNode({
        id: 'recConfPass',
        placeholder: 'Repite tu nueva contraseña',
        autocomplete: 'new-password',
        minLength: 8
      });

      function addGrp(lblText, field) {
        var g = document.createElement('div');
        g.className = 'form-group';
        var l = document.createElement('label');
        l.className = 'form-label';
        l.setAttribute('for', field.input.id);
        l.textContent = lblText;
        g.appendChild(l);
        g.appendChild(field.wrap);
        form.appendChild(g);
      }

      addGrp('Nueva contraseña', fNew);
      addGrp('Confirmar nueva contraseña', fConf);

      var actions = document.createElement('div');
      actions.className = 'form-actions';
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn--ghost';
      cancelBtn.textContent = 'Cancelar';
      cancelBtn.addEventListener('click', function () { closeModal(false); });

      var saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn btn--primary';
      saveBtn.textContent = 'Cambiar contraseña';

      actions.appendChild(cancelBtn);
      actions.appendChild(saveBtn);
      form.appendChild(actions);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        hideAllPasswords(form);
        clearInlineAlert(alertEl);

        var p1 = fNew.input.value;
        var p2 = fConf.input.value;

        if (p1.length < 8 || p1.length > 72) {
          setInlineAlert(alertEl, 'error', 'La nueva contraseña debe tener entre 8 y 72 caracteres.');
          return;
        }
        if (p1 !== p2) {
          setInlineAlert(alertEl, 'error', 'Las contraseñas no coinciden.');
          return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Guardando...';

        fetch(API_BASE + '/api/auth/recuperar-password/restablecer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ resetToken: resetToken, nuevaPassword: p1 })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
          })
          .then(function (result) {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Cambiar contraseña';
            if (!result.ok) {
              setInlineAlert(alertEl, 'error', result.data.error || 'No se pudo restablecer la contraseña.');
              return;
            }
            renderStepSuccess(result.data.mensaje);
          })
          .catch(function () {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Cambiar contraseña';
            setInlineAlert(alertEl, 'error', 'No se pudo conectar con el servidor.');
          });
      });

      box.appendChild(heading);
      box.appendChild(desc);
      box.appendChild(alertEl);
      box.appendChild(form);

      openModal('Nueva Contraseña', box);
      bindPasswordHoldReveal(box);
      setTimeout(function () { fNew.input.focus(); }, 60);
    }

    // PANTALLA FINAL: Confirmación de éxito
    function renderStepSuccess(successMsg) {
      clearRecoveryTimer();
      var box = document.createElement('div');
      box.className = 'recovery-success';

      var icon = document.createElement('div');
      icon.className = 'recovery-success__icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '✓';

      var msg = document.createElement('p');
      msg.className = 'recovery-success__msg';
      msg.textContent = successMsg || 'Contraseña cambiada con éxito, vuelva a iniciar sesión.';

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--primary btn--full';
      btn.textContent = 'Volver a Iniciar Sesión';
      btn.addEventListener('click', function () {
        closeModal(true);
        var tabLogin = document.getElementById('tabLogin');
        if (tabLogin) tabLogin.click();
        var lEmail = document.getElementById('loginEmail');
        var lPass  = document.getElementById('loginPassword');
        var lErr   = document.getElementById('loginError');
        if (lEmail && recoveryEmail) lEmail.value = recoveryEmail;
        if (lPass) lPass.value = '';
        if (lErr) lErr.setAttribute('hidden', '');
        if (lPass) setTimeout(function () { lPass.focus(); }, 100);
      });

      box.appendChild(icon);
      box.appendChild(msg);
      box.appendChild(btn);

      openModal('Contraseña Actualizada', box);
    }

    renderStep1Email();
  }

  var CURRENT_USER = {
    id: '',
    nombre: '',
    email: '',
    rol: 'user',
    activo: true,
    debeCambiarPassword: false,
    fotoPerfil: '',
    createdAt: null
  };
  var CURRENT_USER_EMAIL = '';
  var IS_ADMIN = false;
  var EVENTS_INITIALIZED = false;
  var MODAL_LOCKED = false;
  var ADMIN_USERS_CACHE = [];

  function setCurrentUser(u) {
    if (!u) return;
    CURRENT_USER.id = u.id || u._id || CURRENT_USER.id || '';
    CURRENT_USER.nombre = u.nombre || CURRENT_USER.nombre || 'Usuario';
    CURRENT_USER.email = u.email || CURRENT_USER.email || '';
    CURRENT_USER.rol = u.rol || CURRENT_USER.rol || 'user';
    CURRENT_USER.activo = u.activo !== false;
    CURRENT_USER.debeCambiarPassword = Boolean(u.debeCambiarPassword);
    if (typeof u.fotoPerfil === 'string') {
      CURRENT_USER.fotoPerfil = u.fotoPerfil;
    }
    if (u.createdAt !== undefined) {
      CURRENT_USER.createdAt = u.createdAt;
    }
    CURRENT_USER_EMAIL = CURRENT_USER.email;
    IS_ADMIN = (CURRENT_USER.rol === 'admin');
  }

  function persistAuthUser() {
    if (!AUTH_TOKEN) return;
    var payload = {
      token: AUTH_TOKEN,
      id: CURRENT_USER.id,
      nombre: CURRENT_USER.nombre,
      email: CURRENT_USER.email,
      rol: CURRENT_USER.rol,
      fotoPerfil: CURRENT_USER.fotoPerfil || '',
      createdAt: CURRENT_USER.createdAt || null
    };
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      // Si el almacenamiento está justo por tamaño de foto, guardar sin foto (se sincroniza en /api/auth/me)
      try {
        payload.fotoPerfil = '';
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload));
      } catch (_) { /* ignorar */ }
    }
  }

  function getUserInitials(nombre) {
    var clean = String(nombre || 'U').trim();
    if (!clean) return 'U';
    var parts = clean.split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
    }
    return clean.substring(0, 2).toUpperCase();
  }

  function renderAvatarElement(container, fotoPerfil, nombre, imgClass) {
    if (!container) return;
    while (container.firstChild) container.removeChild(container.firstChild);
    if (typeof fotoPerfil === 'string' && fotoPerfil.indexOf('data:image/') === 0) {
      var img = document.createElement('img');
      img.src = fotoPerfil;
      img.alt = nombre || 'Foto de perfil';
      if (imgClass) img.className = imgClass;
      container.appendChild(img);
    } else {
      container.textContent = getUserInitials(nombre);
    }
  }

  function updateHeaderUserUI() {
    var greetingEl = document.getElementById('userGreeting');
    if (greetingEl) {
      greetingEl.textContent = CURRENT_USER.nombre || 'Usuario';
    }
    var avatarEl = document.getElementById('headerAvatar');
    if (avatarEl) {
      renderAvatarElement(avatarEl, CURRENT_USER.fotoPerfil, CURRENT_USER.nombre, 'header__avatar-img');
    }
    var profileBtn = document.getElementById('profileBtn');
    if (profileBtn && profileBtn.getAttribute('data-profile-bound') !== 'true') {
      profileBtn.setAttribute('data-profile-bound', 'true');
      profileBtn.addEventListener('click', function () {
        openProfileModal('perfil');
      });
    }
  }

  function onLoginSuccess(data, progress, errorEl) {
    AUTH_TOKEN = data.token;
    setCurrentUser(data.usuario || {});
    persistAuthUser();
    showApp(CURRENT_USER, progress, errorEl);
  }

  function showApp(userData, progress, errorEl) {
    var authScreen = document.getElementById('authScreen');
    var appMain    = document.getElementById('appMain');

    setCurrentUser(userData);
    updateHeaderUserUI();

    // Preparar DOM y eventos una sola vez
    cacheDom();
    loadUIPrefs();
    setDefaultPrefs();
    setupEvents();

    // Si proviene del formulario de login/registro, llenar la barra integrada antes de revelar la app
    if (progress) {
      if (CURRENT_USER.debeCambiarPassword) {
        progress.complete('¡Listo!', function () {
          authScreen.setAttribute('hidden', '');
          appMain.removeAttribute('hidden');
          render();
          openForcedPasswordChangeModal();
        });
        return;
      }

      initFromAPI(
        progress,
        function onReady() {
          progress.complete('¡Listo!', function () {
            authScreen.setAttribute('hidden', '');
            appMain.removeAttribute('hidden');
            updateHeaderUserUI();
            render();
            fetchEconomicIndicators();
          });
        },
        function onFail(msg) {
          AUTH_TOKEN = null;
          try { localStorage.removeItem(AUTH_STORAGE_KEY); } catch (e) { /* ignorar */ }
          progress.reset();
          if (errorEl) {
            errorEl.textContent = msg || 'No se pudieron cargar tus datos. Intenta nuevamente.';
            errorEl.removeAttribute('hidden');
          }
        }
      );
      return;
    }

    // Restauración automática de sesión al recargar la página
    authScreen.setAttribute('hidden', '');
    appMain.removeAttribute('hidden');
    render();
    fetchEconomicIndicators();
    initFromAPI();
  }

  // ============================================================
  // MÓDULO PERFIL PERSONAL & GESTIÓN DE USUARIOS (ADMIN)
  // ============================================================

  function processProfileImageFile(file, onSuccess, onError) {
    var allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!file || allowedTypes.indexOf(file.type) === -1) {
      onError('Selecciona una imagen válida en formato JPG, PNG o WebP.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      onError('La imagen seleccionada supera el límite de 10 MB.');
      return;
    }

    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        try {
          var size = 200;
          var canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          var ctx = canvas.getContext('2d');
          var minSide = Math.min(img.width, img.height);
          var sx = Math.floor((img.width - minSide) / 2);
          var sy = Math.floor((img.height - minSide) / 2);
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

          var dataUrl = '';
          try {
            dataUrl = canvas.toDataURL('image/webp', 0.82);
          } catch (_) { /* fallback abajo */ }
          if (!dataUrl || dataUrl.indexOf('data:image/webp') !== 0) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          }
          if (dataUrl.length > 190000) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.65);
          }
          if (dataUrl.length > 190000) {
            onError('No se pudo comprimir lo suficiente la imagen. Prueba con otra fotografía.');
            return;
          }
          onSuccess(dataUrl);
        } catch (err) {
          onError('No se pudo procesar la imagen seleccionada.');
        }
      };
      img.onerror = function () {
        onError('El archivo seleccionado no es una imagen válida.');
      };
      img.src = ev.target.result;
    };
    reader.onerror = function () {
      onError('Error al leer la imagen desde tu dispositivo.');
    };
    reader.readAsDataURL(file);
  }

  function setInlineAlert(el, type, text) {
    if (!el) return;
    el.className = 'profile-alert profile-alert--' + type;
    el.textContent = text;
    el.removeAttribute('hidden');
  }

  function clearInlineAlert(el) {
    if (!el) return;
    el.textContent = '';
    el.setAttribute('hidden', '');
  }

  function escapeCsvCell(val) {
    var str = String(val === undefined || val === null ? '' : val);
    // Protección contra CSV Formula Injection (=, +, -, @ al inicio)
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    if (str.indexOf(';') !== -1 || str.indexOf('"') !== -1 || str.indexOf('\n') !== -1) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function triggerDownloadFile(filename, content, mimeType) {
    var blob = new Blob([content], { type: mimeType });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function buildDateForMonth(monthKey) {
    var today = new Date();
    var parts = String(monthKey || getCurrentMonthKey()).split('-');
    var year  = parseInt(parts[0], 10);
    var month = parseInt(parts[1], 10);
    var maxDay = new Date(year, month, 0).getDate();
    var day = Math.min(today.getDate(), maxDay);
    return year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  }

  function resolveTransactionDate(tx) {
    var mes = tx.mes || '';
    var fechaIso = '';
    if (tx.fecha) {
      var raw = String(tx.fecha);
      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        fechaIso = raw.substring(0, 10);
      }
    }

    // Recuperar el día real desde createdAt si el registro antiguo fue guardado con día fijo 15
    if (tx.createdAt && (!fechaIso || (mes && fechaIso === mes + '-15'))) {
      var created = new Date(tx.createdAt);
      if (!isNaN(created.getTime())) {
        var cYear  = created.getFullYear();
        var cMonth = String(created.getMonth() + 1).padStart(2, '0');
        var cDay   = String(created.getDate()).padStart(2, '0');
        var createdMonth = cYear + '-' + cMonth;
        if (!mes || createdMonth === mes) {
          fechaIso = createdMonth + '-' + cDay;
        }
      }
    }

    if (fechaIso) return fechaIso;
    return mes ? buildDateForMonth(mes) : getToday();
  }

  function formatDateDMY(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
    var p = isoDate.split('-');
    return p[2] + '-' + p[1] + '-' + p[0];
  }

  function exportTransactionsCSV() {
    var header = ['Fecha', 'Tipo', 'Categoría', 'Descripción', 'Monto (CLP)'].join(';');
    var rows = state.transactions.slice().sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || ''));
    }).map(function (tx) {
      var tipoLabel = tx.type === 'income' ? 'Ingreso' : 'Gasto';
      return [
        escapeCsvCell(formatDateDMY(tx.date || '')),
        escapeCsvCell(tipoLabel),
        escapeCsvCell(tx.category || ''),
        escapeCsvCell(tx.description || ''),
        escapeCsvCell(Math.round(tx.amount || 0))
      ].join(';');
    });
    // BOM UTF-8 para que Excel en español reconozca tildes y ñ automáticamente
    var csvContent = '\uFEFF' + [header].concat(rows).join('\r\n');
    triggerDownloadFile('billetera_movimientos_' + getToday() + '.csv', csvContent, 'text/csv;charset=utf-8;');
    showToast('Movimientos exportados en formato Excel (CSV)');
  }

  function exportBackupJSON() {
    var backup = {
      aplicacion: 'Billetera.JS',
      exportadoEl: new Date().toISOString(),
      usuario: {
        nombre: CURRENT_USER.nombre,
        email: CURRENT_USER.email
      },
      saldosIniciales: state.initialBalances,
      categorias: {
        ingresos: state.incomeCategories.map(function (c) { return c.nombre; }),
        gastos: state.expenseCategories.map(function (c) { return c.nombre; })
      },
      transacciones: state.transactions
    };
    triggerDownloadFile(
      'billetera_respaldo_' + getToday() + '.json',
      JSON.stringify(backup, null, 2),
      'application/json;charset=utf-8;'
    );
    showToast('Respaldo JSON descargado correctamente');
  }

  function openProfileModal(initialTab) {
    var activeTab = initialTab || 'perfil';
    if (activeTab === 'usuarios' && !IS_ADMIN) activeTab = 'perfil';

    var root = document.createElement('div');
    root.className = 'profile-modal';

    var tabsBar = document.createElement('div');
    tabsBar.className = 'profile-tabs';

    var tabDefs = [
      { id: 'perfil', label: 'Mi Perfil' },
      { id: 'seguridad', label: 'Seguridad' },
      { id: 'datos', label: 'Mis Datos' }
    ];
    if (IS_ADMIN) {
      tabDefs.push({ id: 'usuarios', label: 'Usuarios (Admin)' });
    }

    var contentHost = document.createElement('div');
    contentHost.id = 'profileTabHost';

    var tabButtons = {};
    tabDefs.forEach(function (t) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'profile-tab' + (t.id === activeTab ? ' profile-tab--active' : '');
      btn.textContent = t.label;
      btn.addEventListener('click', function () {
        switchTab(t.id);
      });
      tabButtons[t.id] = btn;
      tabsBar.appendChild(btn);
    });

    root.appendChild(tabsBar);
    root.appendChild(contentHost);

    function switchTab(tabId) {
      hideAllPasswords(contentHost);
      activeTab = tabId;
      Object.keys(tabButtons).forEach(function (id) {
        tabButtons[id].classList.toggle('profile-tab--active', id === tabId);
      });
      while (contentHost.firstChild) contentHost.removeChild(contentHost.firstChild);

      if (tabId === 'perfil') {
        contentHost.appendChild(buildProfileInfoTab());
      } else if (tabId === 'seguridad') {
        contentHost.appendChild(buildProfileSecurityTab());
      } else if (tabId === 'datos') {
        contentHost.appendChild(buildProfileDataTab());
      } else if (tabId === 'usuarios' && IS_ADMIN) {
        contentHost.appendChild(buildAdminUsersTab(switchTab));
      }
      bindPasswordHoldReveal(contentHost);
    }

    openModal('Mi Perfil y Cuenta', root, { wide: true });
    switchTab(activeTab);
  }

  function buildProfileInfoTab() {
    var layout = document.createElement('div');
    layout.className = 'profile-layout';

    // Columna izquierda: Foto de perfil
    var avatarCard = document.createElement('div');
    avatarCard.className = 'profile-card profile-avatar-card';

    var preview = document.createElement('div');
    preview.className = 'profile-avatar-preview';
    renderAvatarElement(preview, CURRENT_USER.fotoPerfil, CURRENT_USER.nombre);

    var avatarAlert = document.createElement('div');
    avatarAlert.className = 'profile-alert';
    avatarAlert.setAttribute('hidden', '');

    var fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/jpeg,image/png,image/webp';
    fileInput.className = 'profile-file-input';

    var actions = document.createElement('div');
    actions.className = 'profile-avatar-actions';

    var uploadBtn = document.createElement('button');
    uploadBtn.type = 'button';
    uploadBtn.className = 'btn btn--primary';
    uploadBtn.textContent = CURRENT_USER.fotoPerfil ? 'Cambiar foto' : 'Subir foto de perfil';

    var removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn--ghost';
    removeBtn.textContent = 'Quitar foto';
    if (!CURRENT_USER.fotoPerfil) removeBtn.setAttribute('hidden', '');

    var hint = document.createElement('p');
    hint.className = 'profile-hint';
    hint.textContent = 'JPG, PNG o WebP. Se recorta y optimiza automáticamente.';

    uploadBtn.addEventListener('click', function () {
      clearInlineAlert(avatarAlert);
      fileInput.value = '';
      fileInput.click();
    });

    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      clearInlineAlert(avatarAlert);
      uploadBtn.disabled = true;
      uploadBtn.textContent = 'Procesando...';

      processProfileImageFile(
        file,
        function (dataUrl) {
          authFetch('/api/auth/mi-perfil', {
            method: 'PUT',
            body: JSON.stringify({ fotoPerfil: dataUrl })
          })
            .then(function (res) {
              return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
            })
            .then(function (result) {
              uploadBtn.disabled = false;
              if (!result.ok) {
                uploadBtn.textContent = CURRENT_USER.fotoPerfil ? 'Cambiar foto' : 'Subir foto de perfil';
                setInlineAlert(avatarAlert, 'error', result.data.error || 'No se pudo guardar la foto.');
                return;
              }
              setCurrentUser(result.data.usuario);
              persistAuthUser();
              updateHeaderUserUI();
              renderAvatarElement(preview, CURRENT_USER.fotoPerfil, CURRENT_USER.nombre);
              uploadBtn.textContent = 'Cambiar foto';
              removeBtn.removeAttribute('hidden');
              setInlineAlert(avatarAlert, 'success', 'Foto de perfil actualizada.');
              showToast('Foto de perfil guardada');
            })
            .catch(function () {
              uploadBtn.disabled = false;
              uploadBtn.textContent = CURRENT_USER.fotoPerfil ? 'Cambiar foto' : 'Subir foto de perfil';
              setInlineAlert(avatarAlert, 'error', 'Error de conexión al subir la foto.');
            });
        },
        function (errMsg) {
          uploadBtn.disabled = false;
          uploadBtn.textContent = CURRENT_USER.fotoPerfil ? 'Cambiar foto' : 'Subir foto de perfil';
          setInlineAlert(avatarAlert, 'error', errMsg);
        }
      );
    });

    removeBtn.addEventListener('click', function () {
      clearInlineAlert(avatarAlert);
      removeBtn.disabled = true;
      authFetch('/api/auth/mi-perfil', {
        method: 'PUT',
        body: JSON.stringify({ fotoPerfil: '' })
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
        })
        .then(function (result) {
          removeBtn.disabled = false;
          if (!result.ok) {
            setInlineAlert(avatarAlert, 'error', result.data.error || 'No se pudo quitar la foto.');
            return;
          }
          setCurrentUser(result.data.usuario);
          persistAuthUser();
          updateHeaderUserUI();
          renderAvatarElement(preview, '', CURRENT_USER.nombre);
          uploadBtn.textContent = 'Subir foto de perfil';
          removeBtn.setAttribute('hidden', '');
          setInlineAlert(avatarAlert, 'success', 'Foto eliminada.');
          showToast('Foto de perfil quitada');
        })
        .catch(function () {
          removeBtn.disabled = false;
          setInlineAlert(avatarAlert, 'error', 'Error de conexión al quitar la foto.');
        });
    });

    actions.appendChild(uploadBtn);
    actions.appendChild(removeBtn);
    avatarCard.appendChild(preview);
    avatarCard.appendChild(avatarAlert);
    avatarCard.appendChild(fileInput);
    avatarCard.appendChild(actions);
    avatarCard.appendChild(hint);

    // Columna derecha: Datos personales
    var infoCard = document.createElement('div');
    infoCard.className = 'profile-card';

    var title = document.createElement('h4');
    title.className = 'profile-card__title';
    title.textContent = 'Información Personal';

    var desc = document.createElement('p');
    desc.className = 'profile-card__desc';
    desc.textContent = 'Actualiza cómo se muestra tu nombre en tu cuenta personal.';

    var meta = document.createElement('div');
    meta.className = 'profile-meta';

    var roleChip = document.createElement('span');
    roleChip.className = 'profile-meta__chip';
    roleChip.textContent = IS_ADMIN ? 'Rol: Administrador' : 'Cuenta Personal';
    meta.appendChild(roleChip);

    if (CURRENT_USER.createdAt) {
      var dateChip = document.createElement('span');
      dateChip.className = 'profile-meta__chip';
      dateChip.textContent = 'Miembro desde: ' + new Date(CURRENT_USER.createdAt).toLocaleDateString('es-CL');
      meta.appendChild(dateChip);
    }

    var formAlert = document.createElement('div');
    formAlert.className = 'profile-alert';
    formAlert.setAttribute('hidden', '');

    var form = document.createElement('form');

    var nameGroup = document.createElement('div');
    nameGroup.className = 'form-group';
    var nameLabel = document.createElement('label');
    nameLabel.className = 'form-label';
    nameLabel.setAttribute('for', 'profileNameInput');
    nameLabel.textContent = 'Nombre completo';
    var nameInput = document.createElement('input');
    nameInput.className = 'form-input';
    nameInput.type = 'text';
    nameInput.id = 'profileNameInput';
    nameInput.value = CURRENT_USER.nombre || '';
    nameInput.minLength = 2;
    nameInput.maxLength = 50;
    nameInput.required = true;
    nameGroup.appendChild(nameLabel);
    nameGroup.appendChild(nameInput);

    var emailGroup = document.createElement('div');
    emailGroup.className = 'form-group';
    var emailLabel = document.createElement('label');
    emailLabel.className = 'form-label';
    emailLabel.setAttribute('for', 'profileEmailReadonly');
    emailLabel.textContent = 'Correo electrónico';
    var emailInput = document.createElement('input');
    emailInput.className = 'form-input';
    emailInput.type = 'email';
    emailInput.id = 'profileEmailReadonly';
    emailInput.value = CURRENT_USER.email || '';
    emailInput.readOnly = true;
    emailInput.disabled = true;
    emailGroup.appendChild(emailLabel);
    emailGroup.appendChild(emailInput);

    var formActions = document.createElement('div');
    formActions.className = 'form-actions';
    var saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn btn--primary';
    saveBtn.textContent = 'Guardar nombre';
    formActions.appendChild(saveBtn);

    form.appendChild(nameGroup);
    form.appendChild(emailGroup);
    form.appendChild(formActions);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearInlineAlert(formAlert);
      var nuevoNombre = nameInput.value.trim();

      if (nuevoNombre.length < 2 || nuevoNombre.length > 50 || !VALID_NAME_REGEX.test(nuevoNombre)) {
        setInlineAlert(formAlert, 'error', 'El nombre debe tener entre 2 y 50 caracteres válidos.');
        return;
      }

      if (nuevoNombre === CURRENT_USER.nombre) {
        setInlineAlert(formAlert, 'warning', 'No hay cambios en el nombre.');
        return;
      }

      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando...';

      authFetch('/api/auth/mi-perfil', {
        method: 'PUT',
        body: JSON.stringify({ nombre: nuevoNombre })
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
        })
        .then(function (result) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Guardar nombre';
          if (!result.ok) {
            setInlineAlert(formAlert, 'error', result.data.error || 'No se pudo actualizar el nombre.');
            return;
          }
          setCurrentUser(result.data.usuario);
          persistAuthUser();
          updateHeaderUserUI();
          renderAvatarElement(preview, CURRENT_USER.fotoPerfil, CURRENT_USER.nombre);
          setInlineAlert(formAlert, 'success', 'Nombre actualizado correctamente.');
          showToast('Nombre actualizado');
        })
        .catch(function () {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Guardar nombre';
          setInlineAlert(formAlert, 'error', 'Error de conexión al guardar.');
        });
    });

    infoCard.appendChild(title);
    infoCard.appendChild(desc);
    infoCard.appendChild(meta);
    infoCard.appendChild(formAlert);
    infoCard.appendChild(form);

    layout.appendChild(avatarCard);
    layout.appendChild(infoCard);
    return layout;
  }

  function buildProfileSecurityTab() {
    var grid = document.createElement('div');
    grid.className = 'profile-security-grid';

    // Tarjeta izquierda: Cambiar mi contraseña
    var passCard = document.createElement('div');
    passCard.className = 'profile-card';

    var title = document.createElement('h4');
    title.className = 'profile-card__title';
    title.textContent = 'Cambiar mi Contraseña';

    var desc = document.createElement('p');
    desc.className = 'profile-card__desc';
    desc.textContent = 'Usa al menos 8 caracteres. Al cambiarla, cualquier otra sesión abierta en otros dispositivos se cerrará automáticamente.';

    var alertBox = document.createElement('div');
    alertBox.className = 'profile-alert';
    alertBox.setAttribute('hidden', '');

    var form = document.createElement('form');

    var curField = createPasswordFieldNode({
      id: 'secCurrentPass',
      placeholder: 'Tu contraseña actual',
      autocomplete: 'current-password',
      minLength: 1
    });
    var newField = createPasswordFieldNode({
      id: 'secNewPass',
      placeholder: 'Mínimo 8 caracteres',
      autocomplete: 'new-password',
      minLength: 8
    });
    var confField = createPasswordFieldNode({
      id: 'secConfirmPass',
      placeholder: 'Repite la nueva contraseña',
      autocomplete: 'new-password',
      minLength: 8
    });

    function addFieldGroup(labelText, fieldObj) {
      var grp = document.createElement('div');
      grp.className = 'form-group';
      var lbl = document.createElement('label');
      lbl.className = 'form-label';
      lbl.setAttribute('for', fieldObj.input.id);
      lbl.textContent = labelText;
      grp.appendChild(lbl);
      grp.appendChild(fieldObj.wrap);
      form.appendChild(grp);
    }

    addFieldGroup('Contraseña actual', curField);
    addFieldGroup('Nueva contraseña', newField);
    addFieldGroup('Confirmar nueva contraseña', confField);

    var actions = document.createElement('div');
    actions.className = 'form-actions';
    var submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn btn--primary';
    submitBtn.textContent = 'Actualizar contraseña';
    actions.appendChild(submitBtn);
    form.appendChild(actions);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      hideAllPasswords(form);
      clearInlineAlert(alertBox);

      var actual  = curField.input.value;
      var nueva   = newField.input.value;
      var confirmPass = confField.input.value;

      if (!actual) {
        setInlineAlert(alertBox, 'error', 'Ingresa tu contraseña actual.');
        return;
      }
      if (nueva.length < 8 || nueva.length > 72) {
        setInlineAlert(alertBox, 'error', 'La nueva contraseña debe tener entre 8 y 72 caracteres.');
        return;
      }
      if (nueva !== confirmPass) {
        setInlineAlert(alertBox, 'error', 'La nueva contraseña y su confirmación no coinciden.');
        return;
      }
      if (nueva === actual) {
        setInlineAlert(alertBox, 'error', 'La nueva contraseña debe ser distinta a la actual.');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Actualizando...';

      authFetch('/api/auth/mi-password', {
        method: 'PUT',
        allowPassword401: true,
        body: JSON.stringify({ passwordActual: actual, nuevaPassword: nueva })
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
        })
        .then(function (result) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Actualizar contraseña';
          if (!result.ok) {
            setInlineAlert(alertBox, 'error', result.data.error || 'No se pudo cambiar la contraseña.');
            return;
          }
          if (result.data.token) {
            AUTH_TOKEN = result.data.token;
          }
          setCurrentUser(result.data.usuario);
          persistAuthUser();
          curField.input.value = '';
          newField.input.value = '';
          confField.input.value = '';
          setInlineAlert(alertBox, 'success', 'Contraseña actualizada con éxito. Tus demás sesiones fueron cerradas.');
          showToast('Contraseña actualizada');
        })
        .catch(function () {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Actualizar contraseña';
          setInlineAlert(alertBox, 'error', 'Error de conexión al cambiar la contraseña.');
        });
    });

    passCard.appendChild(title);
    passCard.appendChild(desc);
    passCard.appendChild(alertBox);
    passCard.appendChild(form);

    // Tarjeta derecha: Sesiones en otros dispositivos
    var sessCard = document.createElement('div');
    sessCard.className = 'profile-card';

    var sessTitle = document.createElement('h4');
    sessTitle.className = 'profile-card__title';
    sessTitle.textContent = 'Sesiones Activas';

    var sessDesc = document.createElement('p');
    sessDesc.className = 'profile-card__desc';
    sessDesc.textContent = 'Si iniciaste sesión en otro computador o celular y olvidaste cerrar sesión, puedes invalidar todos los accesos anteriores con un clic sin salir de este navegador.';

    var sessAlert = document.createElement('div');
    sessAlert.className = 'profile-alert';
    sessAlert.setAttribute('hidden', '');

    var revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'btn btn--warning btn--full';
    revokeBtn.textContent = 'Cerrar sesión en otros dispositivos';

    revokeBtn.addEventListener('click', function () {
      clearInlineAlert(sessAlert);
      revokeBtn.disabled = true;
      revokeBtn.textContent = 'Cerrando sesiones...';

      authFetch('/api/auth/cerrar-otras-sesiones', { method: 'POST' })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
        })
        .then(function (result) {
          revokeBtn.disabled = false;
          revokeBtn.textContent = 'Cerrar sesión en otros dispositivos';
          if (!result.ok) {
            setInlineAlert(sessAlert, 'error', result.data.error || 'No se pudieron cerrar las demás sesiones.');
            return;
          }
          if (result.data.token) {
            AUTH_TOKEN = result.data.token;
          }
          setCurrentUser(result.data.usuario);
          persistAuthUser();
          setInlineAlert(sessAlert, 'success', 'Listo: solo esta sesión permanece activa.');
          showToast('Otras sesiones cerradas');
        })
        .catch(function () {
          revokeBtn.disabled = false;
          revokeBtn.textContent = 'Cerrar sesión en otros dispositivos';
          setInlineAlert(sessAlert, 'error', 'Error de conexión.');
        });
    });

    sessCard.appendChild(sessTitle);
    sessCard.appendChild(sessDesc);
    sessCard.appendChild(sessAlert);
    sessCard.appendChild(revokeBtn);

    grid.appendChild(passCard);
    grid.appendChild(sessCard);
    return grid;
  }

  function buildProfileDataTab() {
    var wrap = document.createElement('div');

    var incomeCount = 0;
    var expenseCount = 0;
    var monthsMap = {};
    state.transactions.forEach(function (tx) {
      if (tx.type === 'income') incomeCount++;
      else expenseCount++;
      if (tx.date) monthsMap[tx.date.substring(0, 7)] = true;
    });
    Object.keys(state.initialBalances || {}).forEach(function (m) {
      if (state.initialBalances[m] > 0) monthsMap[m] = true;
    });

    var statsGrid = document.createElement('div');
    statsGrid.className = 'profile-stats-grid';

    [
      { label: 'Ingresos', value: incomeCount },
      { label: 'Gastos', value: expenseCount },
      { label: 'Categorías', value: state.incomeCategories.length + state.expenseCategories.length },
      { label: 'Meses con datos', value: Object.keys(monthsMap).length }
    ].forEach(function (st) {
      var card = document.createElement('div');
      card.className = 'profile-stat';
      var lbl = document.createElement('span');
      lbl.className = 'profile-stat__label';
      lbl.textContent = st.label;
      var val = document.createElement('span');
      val.className = 'profile-stat__value';
      val.textContent = String(st.value);
      card.appendChild(lbl);
      card.appendChild(val);
      statsGrid.appendChild(card);
    });

    var exportGrid = document.createElement('div');
    exportGrid.className = 'profile-export-grid';

    // Exportar CSV
    var csvCard = document.createElement('div');
    csvCard.className = 'profile-card';
    var csvTitle = document.createElement('h4');
    csvTitle.className = 'profile-card__title';
    csvTitle.textContent = 'Exportar a Excel (CSV)';
    var csvDesc = document.createElement('p');
    csvDesc.className = 'profile-card__desc';
    csvDesc.textContent = 'Descarga todos tus ingresos y gastos en una planilla lista para abrir en Microsoft Excel o Google Sheets.';
    var csvBtn = document.createElement('button');
    csvBtn.type = 'button';
    csvBtn.className = 'btn btn--cyan';
    csvBtn.textContent = 'Descargar movimientos (.csv)';
    csvBtn.addEventListener('click', exportTransactionsCSV);
    csvCard.appendChild(csvTitle);
    csvCard.appendChild(csvDesc);
    csvCard.appendChild(csvBtn);

    // Exportar JSON
    var jsonCard = document.createElement('div');
    jsonCard.className = 'profile-card';
    var jsonTitle = document.createElement('h4');
    jsonTitle.className = 'profile-card__title';
    jsonTitle.textContent = 'Respaldo Completo (JSON)';
    var jsonDesc = document.createElement('p');
    jsonDesc.className = 'profile-card__desc';
    jsonDesc.textContent = 'Guarda una copia completa de tus transacciones, categorías y saldos iniciales en tu computador.';
    var jsonBtn = document.createElement('button');
    jsonBtn.type = 'button';
    jsonBtn.className = 'btn btn--purple';
    jsonBtn.textContent = 'Descargar respaldo (.json)';
    jsonBtn.addEventListener('click', exportBackupJSON);
    jsonCard.appendChild(jsonTitle);
    jsonCard.appendChild(jsonDesc);
    jsonCard.appendChild(jsonBtn);

    exportGrid.appendChild(csvCard);
    exportGrid.appendChild(jsonCard);

    wrap.appendChild(statsGrid);
    wrap.appendChild(exportGrid);
    return wrap;
  }

  function buildAdminUsersTab(switchTab) {
    var wrap = document.createElement('div');

    var subpanelHost = document.createElement('div');
    var toolbar = document.createElement('div');
    toolbar.className = 'admin-toolbar';

    var searchInput = document.createElement('input');
    searchInput.className = 'form-input admin-search';
    searchInput.type = 'search';
    searchInput.placeholder = 'Buscar usuario por nombre o correo...';
    searchInput.autocomplete = 'off';

    var filters = document.createElement('div');
    filters.className = 'admin-filters';
    var currentFilter = 'all';
    var filterButtons = {};

    [
      { id: 'all', label: 'Todos' },
      { id: 'active', label: 'Activos' },
      { id: 'inactive', label: 'Desactivados' }
    ].forEach(function (f) {
      var fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.className = 'admin-filter-btn' + (f.id === 'all' ? ' admin-filter-btn--active' : '');
      fBtn.textContent = f.label;
      fBtn.addEventListener('click', function () {
        currentFilter = f.id;
        Object.keys(filterButtons).forEach(function (k) {
          filterButtons[k].classList.toggle('admin-filter-btn--active', k === f.id);
        });
        renderUsersTable();
      });
      filterButtons[f.id] = fBtn;
      filters.appendChild(fBtn);
    });

    toolbar.appendChild(searchInput);
    toolbar.appendChild(filters);

    var tableHost = document.createElement('div');

    wrap.appendChild(subpanelHost);
    wrap.appendChild(toolbar);
    wrap.appendChild(tableHost);

    searchInput.addEventListener('input', renderUsersTable);

    function clearSubpanel() {
      hideAllPasswords(subpanelHost);
      while (subpanelHost.firstChild) subpanelHost.removeChild(subpanelHost.firstChild);
    }

    function openEditUserSubpanel(user) {
      clearSubpanel();
      var panel = document.createElement('div');
      panel.className = 'admin-subpanel';

      var hdr = document.createElement('div');
      hdr.className = 'admin-subpanel__header';
      var title = document.createElement('h4');
      title.className = 'admin-subpanel__title';
      title.textContent = 'Editar usuario: ' + user.nombre;
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'btn btn--sm btn--ghost';
      closeBtn.textContent = 'Cerrar';
      closeBtn.addEventListener('click', clearSubpanel);
      hdr.appendChild(title);
      hdr.appendChild(closeBtn);

      var alertEl = document.createElement('div');
      alertEl.className = 'profile-alert';
      alertEl.setAttribute('hidden', '');

      var form = document.createElement('form');
      var grid = document.createElement('div');
      grid.className = 'admin-subpanel__grid';

      var gName = document.createElement('div');
      gName.className = 'form-group';
      var lName = document.createElement('label');
      lName.className = 'form-label';
      lName.setAttribute('for', 'adminEditName');
      lName.textContent = 'Nombre';
      var iName = document.createElement('input');
      iName.className = 'form-input';
      iName.id = 'adminEditName';
      iName.type = 'text';
      iName.value = user.nombre || '';
      iName.minLength = 2;
      iName.maxLength = 50;
      iName.required = true;
      gName.appendChild(lName);
      gName.appendChild(iName);

      var gEmail = document.createElement('div');
      gEmail.className = 'form-group';
      var lEmail = document.createElement('label');
      lEmail.className = 'form-label';
      lEmail.setAttribute('for', 'adminEditEmail');
      lEmail.textContent = 'Correo electrónico';
      var iEmail = document.createElement('input');
      iEmail.className = 'form-input';
      iEmail.id = 'adminEditEmail';
      iEmail.type = 'email';
      iEmail.value = user.email || '';
      iEmail.maxLength = 254;
      iEmail.required = true;
      gEmail.appendChild(lEmail);
      gEmail.appendChild(iEmail);

      grid.appendChild(gName);
      grid.appendChild(gEmail);

      var actions = document.createElement('div');
      actions.className = 'form-actions';
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn--ghost';
      cancelBtn.textContent = 'Cancelar';
      cancelBtn.addEventListener('click', clearSubpanel);
      var saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn btn--primary';
      saveBtn.textContent = 'Guardar cambios';
      actions.appendChild(cancelBtn);
      actions.appendChild(saveBtn);

      form.appendChild(grid);
      form.appendChild(actions);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        clearInlineAlert(alertEl);
        var nuevoNombre = iName.value.trim();
        var nuevoEmail  = iEmail.value.trim().toLowerCase();

        if (nuevoNombre.length < 2 || nuevoNombre.length > 50 || !VALID_NAME_REGEX.test(nuevoNombre)) {
          setInlineAlert(alertEl, 'error', 'El nombre debe tener entre 2 y 50 caracteres válidos.');
          return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Guardando...';

        authFetch('/api/admin/usuarios/' + user._id, {
          method: 'PUT',
          body: JSON.stringify({ nombre: nuevoNombre, email: nuevoEmail })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
          })
          .then(function (result) {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Guardar cambios';
            if (!result.ok) {
              setInlineAlert(alertEl, 'error', result.data.error || 'No se pudo actualizar el usuario.');
              return;
            }
            if (result.data.token) {
              AUTH_TOKEN = result.data.token;
              setCurrentUser(result.data.usuario);
              persistAuthUser();
              updateHeaderUserUI();
            }
            showToast('Usuario actualizado correctamente');
            clearSubpanel();
            loadAdminUsers();
          })
          .catch(function () {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Guardar cambios';
            setInlineAlert(alertEl, 'error', 'Error de conexión al guardar.');
          });
      });

      panel.appendChild(hdr);
      panel.appendChild(alertEl);
      panel.appendChild(form);
      subpanelHost.appendChild(panel);
      iEmail.focus();
    }

    function openChangePasswordSubpanel(user) {
      clearSubpanel();
      var panel = document.createElement('div');
      panel.className = 'admin-subpanel';

      var hdr = document.createElement('div');
      hdr.className = 'admin-subpanel__header';
      var title = document.createElement('h4');
      title.className = 'admin-subpanel__title';
      title.textContent = 'Cambiar contraseña de: ' + user.email;
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'btn btn--sm btn--ghost';
      closeBtn.textContent = 'Cerrar';
      closeBtn.addEventListener('click', clearSubpanel);
      hdr.appendChild(title);
      hdr.appendChild(closeBtn);

      var alertEl = document.createElement('div');
      alertEl.className = 'profile-alert';
      alertEl.setAttribute('hidden', '');

      var form = document.createElement('form');
      var grid = document.createElement('div');
      grid.className = 'admin-subpanel__grid';

      var fNew = createPasswordFieldNode({
        id: 'adminNewPass',
        placeholder: 'Mínimo 8 caracteres',
        autocomplete: 'new-password',
        minLength: 8
      });
      var fConf = createPasswordFieldNode({
        id: 'adminConfPass',
        placeholder: 'Confirmar contraseña',
        autocomplete: 'new-password',
        minLength: 8
      });

      var g1 = document.createElement('div');
      g1.className = 'form-group';
      var l1 = document.createElement('label');
      l1.className = 'form-label';
      l1.setAttribute('for', fNew.input.id);
      l1.textContent = 'Nueva contraseña';
      g1.appendChild(l1);
      g1.appendChild(fNew.wrap);

      var g2 = document.createElement('div');
      g2.className = 'form-group';
      var l2 = document.createElement('label');
      l2.className = 'form-label';
      l2.setAttribute('for', fConf.input.id);
      l2.textContent = 'Confirmar contraseña';
      g2.appendChild(l2);
      g2.appendChild(fConf.wrap);

      grid.appendChild(g1);
      grid.appendChild(g2);

      var checkLabel = document.createElement('label');
      checkLabel.className = 'profile-checkbox';
      var checkInput = document.createElement('input');
      checkInput.type = 'checkbox';
      checkInput.checked = true;
      var checkText = document.createElement('span');
      checkText.textContent = 'Obligar al usuario a elegir una contraseña nueva en su próximo ingreso';
      checkLabel.appendChild(checkInput);
      checkLabel.appendChild(checkText);

      var actions = document.createElement('div');
      actions.className = 'form-actions';
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn--ghost';
      cancelBtn.textContent = 'Cancelar';
      cancelBtn.addEventListener('click', clearSubpanel);
      var saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn btn--primary';
      saveBtn.textContent = 'Cambiar contraseña';
      actions.appendChild(cancelBtn);
      actions.appendChild(saveBtn);

      form.appendChild(grid);
      form.appendChild(checkLabel);
      form.appendChild(actions);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        hideAllPasswords(form);
        clearInlineAlert(alertEl);

        var p1 = fNew.input.value;
        var p2 = fConf.input.value;
        if (p1.length < 8 || p1.length > 72) {
          setInlineAlert(alertEl, 'error', 'La contraseña debe tener entre 8 y 72 caracteres.');
          return;
        }
        if (p1 !== p2) {
          setInlineAlert(alertEl, 'error', 'Las contraseñas no coinciden.');
          return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Actualizando...';

        authFetch('/api/admin/usuarios/' + user._id + '/password', {
          method: 'PUT',
          allowPassword401: true,
          body: JSON.stringify({ nuevaPassword: p1, forzarCambio: Boolean(checkInput.checked) })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
          })
          .then(function (result) {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Cambiar contraseña';
            if (!result.ok) {
              setInlineAlert(alertEl, 'error', result.data.error || 'No se pudo cambiar la contraseña.');
              return;
            }
            showToast('Contraseña actualizada para ' + user.email);
            clearSubpanel();
            loadAdminUsers();
          })
          .catch(function () {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Cambiar contraseña';
            setInlineAlert(alertEl, 'error', 'Error de conexión.');
          });
      });

      panel.appendChild(hdr);
      panel.appendChild(alertEl);
      panel.appendChild(form);
      subpanelHost.appendChild(panel);
      bindPasswordHoldReveal(panel);
      fNew.input.focus();
    }

    function toggleUserStatus(user) {
      var nuevoEstado = !user.activo;
      var msg = nuevoEstado
        ? '¿Activar nuevamente la cuenta de "' + user.email + '"?'
        : '¿Desactivar la cuenta de "' + user.email + '"? Se cerrará su sesión de inmediato pero sus datos se conservarán.';
      if (!confirm(msg)) return;

      authFetch('/api/admin/usuarios/' + user._id + '/estado', {
        method: 'PATCH',
        body: JSON.stringify({ activo: nuevoEstado })
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
        })
        .then(function (result) {
          if (!result.ok) {
            showToast(result.data.error || 'No se pudo actualizar el estado');
            return;
          }
          showToast(nuevoEstado ? 'Cuenta activada' : 'Cuenta desactivada');
          loadAdminUsers();
        })
        .catch(function () {
          showToast('Error al cambiar el estado de la cuenta');
        });
    }

    function deleteUser(user) {
      if (!confirm('¿Estás seguro de eliminar al usuario "' + user.email + '" y TODOS sus registros? Esta acción no se puede deshacer.')) {
        return;
      }
      authFetch('/api/admin/usuarios/' + user._id, { method: 'DELETE' })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
        })
        .then(function (result) {
          if (!result.ok) {
            showToast(result.data.error || 'No se pudo eliminar el usuario');
            return;
          }
          showToast('Usuario ' + user.email + ' eliminado');
          loadAdminUsers();
        })
        .catch(function () {
          showToast('Error al eliminar usuario');
        });
    }

    function renderUsersTable() {
      while (tableHost.firstChild) tableHost.removeChild(tableHost.firstChild);

      var q = searchInput.value.trim().toLowerCase();
      var filtered = ADMIN_USERS_CACHE.filter(function (u) {
        if (currentFilter === 'active' && u.activo === false) return false;
        if (currentFilter === 'inactive' && u.activo !== false) return false;
        if (q) {
          var haystack = ((u.nombre || '') + ' ' + (u.email || '')).toLowerCase();
          if (haystack.indexOf(q) === -1) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        var empty = document.createElement('p');
        empty.className = 'tx-group__empty';
        empty.textContent = 'No se encontraron usuarios con ese criterio.';
        tableHost.appendChild(empty);
        return;
      }

      var tableWrap = document.createElement('div');
      tableWrap.className = 'admin-table-wrap';

      var table = document.createElement('table');
      table.className = 'admin-user-table';

      var thead = document.createElement('thead');
      var hRow = document.createElement('tr');
      ['Usuario', 'Rol', 'Estado', 'Registro', 'Mov.', 'Acciones'].forEach(function (col, idx) {
        var th = document.createElement('th');
        th.textContent = col;
        if (idx === 4) th.style.textAlign = 'center';
        if (idx === 5) th.style.textAlign = 'right';
        hRow.appendChild(th);
      });
      thead.appendChild(hRow);
      table.appendChild(thead);

      var tbody = document.createElement('tbody');
      filtered.forEach(function (u) {
        var tr = document.createElement('tr');
        var isSelf = u.email === CURRENT_USER.email;
        var isUserAdmin = u.rol === 'admin';
        var isActive = u.activo !== false;

        // Col 1: Usuario (avatar + nombre + email)
        var tdUser = document.createElement('td');
        var cell = document.createElement('div');
        cell.className = 'admin-user-cell';
        var av = document.createElement('div');
        av.className = 'admin-user-avatar';
        renderAvatarElement(av, u.fotoPerfil, u.nombre);
        var meta = document.createElement('div');
        meta.className = 'admin-user-meta';
        var nm = document.createElement('span');
        nm.className = 'admin-user-name';
        nm.textContent = u.nombre + (isSelf ? ' (Tú)' : '');
        var em = document.createElement('span');
        em.className = 'admin-user-email';
        em.textContent = u.email;
        meta.appendChild(nm);
        meta.appendChild(em);
        cell.appendChild(av);
        cell.appendChild(meta);
        tdUser.appendChild(cell);

        // Col 2: Rol
        var tdRol = document.createElement('td');
        var rolBadge = document.createElement('span');
        rolBadge.className = 'admin-badge ' + (isUserAdmin ? 'admin-badge--admin' : 'admin-badge--user');
        rolBadge.textContent = isUserAdmin ? 'Admin' : 'Usuario';
        tdRol.appendChild(rolBadge);

        // Col 3: Estado
        var tdEstado = document.createElement('td');
        var estBadge = document.createElement('span');
        estBadge.className = 'admin-badge ' + (isActive ? 'admin-badge--active' : 'admin-badge--inactive');
        estBadge.textContent = isActive ? 'Activa' : 'Desactivada';
        tdEstado.appendChild(estBadge);
        if (u.debeCambiarPassword) {
          var forceBadge = document.createElement('span');
          forceBadge.className = 'admin-badge admin-badge--force';
          forceBadge.textContent = 'Cambio clave';
          tdEstado.appendChild(forceBadge);
        }

        // Col 4: Registro
        var tdDate = document.createElement('td');
        tdDate.textContent = u.createdAt ? new Date(u.createdAt).toLocaleDateString('es-CL') : '—';

        // Col 5: Registros
        var tdCount = document.createElement('td');
        tdCount.style.textAlign = 'center';
        tdCount.textContent = String(u.txCount || 0);

        // Col 6: Acciones
        var tdActions = document.createElement('td');
        var actWrap = document.createElement('div');
        actWrap.className = 'admin-actions-cell';

        if (isSelf) {
          var selfEditBtn = document.createElement('button');
          selfEditBtn.type = 'button';
          selfEditBtn.className = 'btn btn--sm btn--cyan';
          selfEditBtn.textContent = 'Editar correo';
          selfEditBtn.addEventListener('click', function () { openEditUserSubpanel(u); });

          var selfPassBtn = document.createElement('button');
          selfPassBtn.type = 'button';
          selfPassBtn.className = 'btn btn--sm btn--purple';
          selfPassBtn.textContent = 'Mi clave';
          selfPassBtn.addEventListener('click', function () { switchTab('seguridad'); });

          actWrap.appendChild(selfEditBtn);
          actWrap.appendChild(selfPassBtn);
        } else if (!isUserAdmin) {
          var editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'btn btn--sm btn--cyan';
          editBtn.textContent = 'Editar';
          editBtn.addEventListener('click', function () { openEditUserSubpanel(u); });

          var passBtn = document.createElement('button');
          passBtn.type = 'button';
          passBtn.className = 'btn btn--sm btn--purple';
          passBtn.textContent = 'Clave';
          passBtn.addEventListener('click', function () { openChangePasswordSubpanel(u); });

          var toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = 'btn btn--sm ' + (isActive ? 'btn--warning' : 'btn--green');
          toggleBtn.textContent = isActive ? 'Desactivar' : 'Activar';
          toggleBtn.addEventListener('click', function () { toggleUserStatus(u); });

          var delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn btn--sm btn--outline-danger';
          delBtn.textContent = 'Eliminar';
          delBtn.addEventListener('click', function () { deleteUser(u); });

          actWrap.appendChild(editBtn);
          actWrap.appendChild(passBtn);
          actWrap.appendChild(toggleBtn);
          actWrap.appendChild(delBtn);
        } else {
          var prot = document.createElement('span');
          prot.className = 'profile-hint';
          prot.textContent = 'Protegido';
          actWrap.appendChild(prot);
        }

        tdActions.appendChild(actWrap);

        tr.appendChild(tdUser);
        tr.appendChild(tdRol);
        tr.appendChild(tdEstado);
        tr.appendChild(tdDate);
        tr.appendChild(tdCount);
        tr.appendChild(tdActions);
        tbody.appendChild(tr);
      });

      table.appendChild(tbody);
      tableWrap.appendChild(table);
      tableHost.appendChild(tableWrap);
    }

    function loadAdminUsers() {
      while (tableHost.firstChild) tableHost.removeChild(tableHost.firstChild);
      var loading = document.createElement('p');
      loading.className = 'tx-group__empty';
      loading.textContent = 'Cargando usuarios...';
      tableHost.appendChild(loading);

      authFetch('/api/admin/usuarios')
        .then(function (res) {
          if (!res.ok) throw new Error('Error ' + res.status);
          return res.json();
        })
        .then(function (users) {
          ADMIN_USERS_CACHE = Array.isArray(users) ? users : [];
          renderUsersTable();
        })
        .catch(function (err) {
          console.error('[Admin] Error al cargar usuarios:', err.message);
          while (tableHost.firstChild) tableHost.removeChild(tableHost.firstChild);
          var errP = document.createElement('p');
          errP.className = 'profile-alert profile-alert--error';
          errP.textContent = 'Error al cargar la lista de usuarios.';
          tableHost.appendChild(errP);
        });
    }

    loadAdminUsers();
    return wrap;
  }

  /**
   * Modal obligatorio cuando una cuenta tiene debeCambiarPassword = true
   * (ej. contraseña asignada por administrador). Bloquea el cierre hasta completarlo.
   */
  function openForcedPasswordChangeModal() {
    var box = document.createElement('div');

    var intro = document.createElement('p');
    intro.className = 'profile-card__desc';
    intro.textContent = 'Por seguridad, debes establecer una contraseña nueva antes de acceder a tu billetera.';

    var alertEl = document.createElement('div');
    alertEl.className = 'profile-alert';
    alertEl.setAttribute('hidden', '');

    var form = document.createElement('form');

    var curF = createPasswordFieldNode({
      id: 'forceCurPass',
      placeholder: 'Contraseña temporal o actual',
      autocomplete: 'current-password',
      minLength: 1
    });
    var newF = createPasswordFieldNode({
      id: 'forceNewPass',
      placeholder: 'Nueva contraseña (mín. 8 caracteres)',
      autocomplete: 'new-password',
      minLength: 8
    });
    var confF = createPasswordFieldNode({
      id: 'forceConfPass',
      placeholder: 'Confirmar nueva contraseña',
      autocomplete: 'new-password',
      minLength: 8
    });

    function addGrp(lblText, field) {
      var g = document.createElement('div');
      g.className = 'form-group';
      var l = document.createElement('label');
      l.className = 'form-label';
      l.setAttribute('for', field.input.id);
      l.textContent = lblText;
      g.appendChild(l);
      g.appendChild(field.wrap);
      form.appendChild(g);
    }

    addGrp('Contraseña con la que ingresaste', curF);
    addGrp('Nueva contraseña', newF);
    addGrp('Confirmar nueva contraseña', confF);

    var actions = document.createElement('div');
    actions.className = 'form-actions';
    var outBtn = document.createElement('button');
    outBtn.type = 'button';
    outBtn.className = 'btn btn--ghost';
    outBtn.textContent = 'Cerrar sesión';
    outBtn.addEventListener('click', logout);

    var saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn btn--primary';
    saveBtn.textContent = 'Guardar y entrar';

    actions.appendChild(outBtn);
    actions.appendChild(saveBtn);
    form.appendChild(actions);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      hideAllPasswords(form);
      clearInlineAlert(alertEl);

      var actual = curF.input.value;
      var nueva  = newF.input.value;
      var conf   = confF.input.value;

      if (!actual) {
        setInlineAlert(alertEl, 'error', 'Ingresa la contraseña con la que iniciaste sesión.');
        return;
      }
      if (nueva.length < 8 || nueva.length > 72) {
        setInlineAlert(alertEl, 'error', 'La nueva contraseña debe tener entre 8 y 72 caracteres.');
        return;
      }
      if (nueva !== conf) {
        setInlineAlert(alertEl, 'error', 'Las contraseñas no coinciden.');
        return;
      }
      if (nueva === actual) {
        setInlineAlert(alertEl, 'error', 'Debes elegir una contraseña distinta a la temporal.');
        return;
      }

      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando...';

      authFetch('/api/auth/mi-password', {
        method: 'PUT',
        allowPassword401: true,
        body: JSON.stringify({ passwordActual: actual, nuevaPassword: nueva })
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
        })
        .then(function (result) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Guardar y entrar';
          if (!result.ok) {
            setInlineAlert(alertEl, 'error', result.data.error || 'No se pudo actualizar la contraseña.');
            return;
          }
          if (result.data.token) AUTH_TOKEN = result.data.token;
          setCurrentUser(result.data.usuario);
          persistAuthUser();
          updateHeaderUserUI();
          closeModal(true);
          showToast('Contraseña actualizada. ¡Bienvenido!');
          fetchEconomicIndicators();
          initFromAPI();
        })
        .catch(function () {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Guardar y entrar';
          setInlineAlert(alertEl, 'error', 'Error de conexión al guardar.');
        });
    });

    box.appendChild(intro);
    box.appendChild(alertEl);
    box.appendChild(form);
    openModal('Cambio de Contraseña Obligatorio', box, { locked: true });
    bindPasswordHoldReveal(box);
  }

  function logout() {
    AUTH_TOKEN = null;
    try { localStorage.removeItem(AUTH_STORAGE_KEY); } catch (e) { /* ignorar */ }
    location.reload();
  }

  function tryRestoreSession() {
    try {
      var raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (raw) {
        var data = JSON.parse(raw);
        if (data && data.token) {
          AUTH_TOKEN = data.token;
          showApp(data);
          return true;
        }
      }
    } catch (e) { /* ignorar */ }
    return false;
  }

  // ============================================================
  // STATE
  // ============================================================
  var state = {
    initialBalances: {},
    incomeCategories: [],
    expenseCategories: [],
    transactions: [],
    selectedMonth: '',
    compareActive: false,
    compareMonth: ''
  };

  // ============================================================
  // DOM REFERENCES
  // ============================================================
  var dom = {};

  function cacheDom() {
    dom.initialBalanceInput = document.getElementById('initialBalance');
    dom.availableBalance = document.getElementById('availableBalance');
    dom.monthLabel      = document.getElementById('monthLabel');
    dom.monthPickerBtn  = document.getElementById('monthPickerBtn');
    dom.monthDropdown   = document.getElementById('monthDropdown');
    dom.prevMonthBtn    = document.getElementById('prevMonthBtn');
    dom.nextMonthBtn    = document.getElementById('nextMonthBtn');
    dom.prevYear        = document.getElementById('prevYear');
    dom.nextYear        = document.getElementById('nextYear');
    dom.incomeList = document.getElementById('incomeList');
    dom.expenseList = document.getElementById('expenseList');
    dom.totalIncome = document.getElementById('totalIncome');
    dom.totalExpenses = document.getElementById('totalExpenses');
    dom.chartBars = document.getElementById('chartBars');
    dom.addIncome = document.getElementById('addIncome');
    dom.addExpense = document.getElementById('addExpense');
    dom.manageIncomeCats = document.getElementById('manageIncomeCats');
    dom.manageExpenseCats = document.getElementById('manageExpenseCats');
    dom.modalOverlay = document.getElementById('modalOverlay');
    dom.modalContent = document.getElementById('modalContent');
    dom.modalTitle = document.getElementById('modalTitle');
    dom.modalBody = document.getElementById('modalBody');
    dom.modalClose = document.getElementById('modalClose');
    dom.toastContainer = document.getElementById('toastContainer');
    dom.toggleCompare = document.getElementById('toggleCompare');
    dom.comparePanel = document.getElementById('comparePanel');
    dom.compareMonthLabel = document.getElementById('compareMonthLabel');
    dom.comparePrev = document.getElementById('comparePrev');
    dom.compareNext = document.getElementById('compareNext');
    dom.chartLegend = document.getElementById('chartLegend');
    dom.clearAllExpenses = document.getElementById('clearAllExpenses');
    dom.indicatorsGrid   = document.getElementById('indicatorsGrid');
    dom.indicatorsDate   = document.getElementById('indicatorsDate');
    dom.nonCurrentMonthBanner = document.getElementById('nonCurrentMonthBanner');
    dom.nonCurrentMonthText   = document.getElementById('nonCurrentMonthText');
    dom.goCurrentMonthBtn     = document.getElementById('goCurrentMonthBtn');
  }

  // ============================================================
  // UTILITY FUNCTIONS
  // ============================================================

  function formatCLP(amount, spaceAfterSymbol) {
    var symbol = spaceAfterSymbol ? '$ ' : '$';
    return symbol + Math.round(amount).toLocaleString('es-CL');
  }

  function generateId() {
    return 'tx_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
  }

  function getToday() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function getCurrentMonthKey() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function monthKeyToLabel(key) {
    var parts = key.split('-');
    var year = parseInt(parts[0], 10);
    var month = parseInt(parts[1], 10) - 1;
    return MONTHS[month] + ' ' + year;
  }

  function parseMonthKey(key) {
    var parts = key.split('-');
    return { year: parseInt(parts[0], 10), month: parseInt(parts[1], 10) - 1 };
  }

  function addMonths(key, delta) {
    var p = parseMonthKey(key);
    p.month += delta;
    if (p.month > 11) { p.month = 0; p.year += 1; }
    if (p.month < 0) { p.month = 11; p.year -= 1; }
    return p.year + '-' + String(p.month + 1).padStart(2, '0');
  }

  function sanitizeString(str) {
    return String(str).replace(/[&<>"']/g, function (ch) {
      switch (ch) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case "'": return '&#39;';
        default: return ch;
      }
    });
  }

  function validateAmount(val) {
    var num = parseFloat(val);
    if (isNaN(num) || num < 0) return null;
    return num;
  }

  function isSameMonth(tx, monthKey) {
    return tx.date && tx.date.substring(0, 7) === monthKey;
  }

  function getMonthTransactions(monthKey) {
    return state.transactions.filter(function (tx) {
      return isSameMonth(tx, monthKey);
    });
  }

  function getTotalByCategory(transactions, type) {
    var totals = {};
    transactions.forEach(function (tx) {
      if (tx.type !== type) return;
      if (!totals[tx.category]) totals[tx.category] = 0;
      totals[tx.category] += tx.amount;
    });
    return totals;
  }

  // ============================================================
  // STORAGE — solo preferencias de UI (no datos)
  // ============================================================

  function loadUIPrefs() {
    var raw;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
    if (raw) {
      try {
        var data = JSON.parse(raw);
        state.selectedMonth = typeof data.selectedMonth === 'string' && data.selectedMonth.match(/^\d{4}-\d{2}$/) ? data.selectedMonth : getCurrentMonthKey();
        state.compareActive  = data.compareActive === true;
        state.compareMonth   = typeof data.compareMonth === 'string' && data.compareMonth.match(/^\d{4}-\d{2}$/) ? data.compareMonth : addMonths(state.selectedMonth, -1);
      } catch (e) {
        setDefaultPrefs();
      }
    } else {
      setDefaultPrefs();
    }
  }

  function setDefaultPrefs() {
    var current = getCurrentMonthKey();
    state.selectedMonth  = current;
    state.compareActive  = false;
    state.compareMonth   = addMonths(current, -1);
    // Datos vacíos hasta que llegue la API
    state.initialBalances   = {};
    state.incomeCategories  = [];
    state.expenseCategories = [];
    state.transactions      = [];
  }

  // Guarda SOLO preferencias de UI (mes, comparación)
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        selectedMonth: state.selectedMonth,
        compareActive: state.compareActive,
        compareMonth:  state.compareMonth
      }));
    } catch (e) { /* ignorar */ }
  }

  // ============================================================
  // LOADING SPINNER
  // ============================================================

  function showLoading() {
    var el = document.getElementById('appLoadingOverlay');
    if (el) el.removeAttribute('hidden');
  }

  function hideLoading() {
    var el = document.getElementById('appLoadingOverlay');
    if (el) el.setAttribute('hidden', '');
  }

  function showApiError(msg) {
    var el = document.getElementById('appLoadingOverlay');
    if (!el) return;
    el.innerHTML =
      '<div class="loading-overlay__box">' +
        '<span style="font-size:2.5rem">⚠️</span>' +
        '<p style="color:#f87171;font-weight:600;margin-top:12px">' + sanitizeString(msg || 'Error al conectar con el servidor') + '</p>' +
        '<p style="color:var(--text-muted);font-size:0.85rem;margin-top:6px">Verifica tu conexión e intenta nuevamente.</p>' +
        '<button class="btn btn--ghost" id="retryApiBtn" style="margin-top:18px">Reintentar</button>' +
      '</div>';
    var retryBtn = document.getElementById('retryApiBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', function () { location.reload(); });
    }
    el.removeAttribute('hidden');
  }

  // ============================================================
  // RENDER
  // ============================================================

  var MODAL_CLOSE_TIMER = null;
  var INITIAL_BALANCE_UNLOCKED_MONTH = null;

  function isViewingCurrentMonth() {
    return state.selectedMonth === getCurrentMonthKey();
  }

  function setSelectedMonth(newMonthKey) {
    state.selectedMonth = newMonthKey;
    INITIAL_BALANCE_UNLOCKED_MONTH = null;
    saveState();
    render();
  }

  function renderMonthWarningBanner() {
    if (!dom.nonCurrentMonthBanner || !dom.nonCurrentMonthText) return;
    if (isViewingCurrentMonth()) {
      dom.nonCurrentMonthBanner.setAttribute('hidden', '');
      return;
    }

    var selectedLabel = monthKeyToLabel(state.selectedMonth);
    var currentLabel  = monthKeyToLabel(getCurrentMonthKey());

    while (dom.nonCurrentMonthText.firstChild) {
      dom.nonCurrentMonthText.removeChild(dom.nonCurrentMonthText.firstChild);
    }
    dom.nonCurrentMonthText.appendChild(document.createTextNode('Estás viendo '));
    var selStrong = document.createElement('strong');
    selStrong.textContent = selectedLabel;
    dom.nonCurrentMonthText.appendChild(selStrong);
    dom.nonCurrentMonthText.appendChild(document.createTextNode(' y actualmente estamos en '));
    var curStrong = document.createElement('strong');
    curStrong.textContent = currentLabel;
    dom.nonCurrentMonthText.appendChild(curStrong);
    dom.nonCurrentMonthText.appendChild(document.createTextNode('. Cualquier cambio requerirá confirmación previa.'));

    dom.nonCurrentMonthBanner.removeAttribute('hidden');
  }

  /**
   * Guardia obligatoria para meses distintos al mes actual.
   * Si el usuario está en otro mes, abre un modal de advertencia y solo ejecuta
   * `onAccept` si presiona "Aceptar y continuar". Si presiona "Cancelar", bloquea la acción.
   */
  function confirmNonCurrentMonth(actionDescription, onAccept, opts) {
    if (isViewingCurrentMonth()) {
      onAccept();
      return;
    }

    var selectedLabel = monthKeyToLabel(state.selectedMonth);
    var currentLabel  = monthKeyToLabel(getCurrentMonthKey());

    var container = document.createElement('div');
    container.className = 'month-guard';

    var box = document.createElement('div');
    box.className = 'month-guard__box';

    var icon = document.createElement('span');
    icon.className = 'month-guard__icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '⚠️';

    var msg = document.createElement('p');
    msg.className = 'month-guard__message';
    msg.appendChild(document.createTextNode('Vas a '));

    var actSpan = document.createElement('strong');
    actSpan.textContent = actionDescription;
    msg.appendChild(actSpan);

    msg.appendChild(document.createTextNode(' en '));

    var selSpan = document.createElement('span');
    selSpan.className = 'month-guard__highlight';
    selSpan.textContent = selectedLabel;
    msg.appendChild(selSpan);

    msg.appendChild(document.createTextNode(' y estamos en el mes de '));

    var curSpan = document.createElement('span');
    curSpan.className = 'month-guard__highlight';
    curSpan.textContent = currentLabel;
    msg.appendChild(curSpan);

    msg.appendChild(document.createTextNode('.'));

    box.appendChild(icon);
    box.appendChild(msg);

    var subtext = document.createElement('p');
    subtext.className = 'month-guard__subtext';
    subtext.textContent = 'Si deseas continuar en ' + selectedLabel + ', presiona Aceptar. De lo contrario, presiona Cancelar y no se realizará ninguna acción.';

    var actions = document.createElement('div');
    actions.className = 'form-actions';

    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn--ghost';
    cancelBtn.textContent = 'Cancelar';
    cancelBtn.addEventListener('click', function () {
      closeModal(false);
    });

    var acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'btn btn--warning';
    acceptBtn.textContent = 'Aceptar y continuar';
    acceptBtn.addEventListener('click', function () {
      if (!(opts && opts.keepsModalOpen)) {
        closeModal(true);
      }
      onAccept();
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(acceptBtn);

    container.appendChild(box);
    container.appendChild(subtext);
    container.appendChild(actions);

    openModal('Aviso: Mes distinto al actual', container);
  }

  function render() {
    renderMonthNav();
    renderMonthWarningBanner();
    renderBalance();
    renderIncome();
    renderExpenses();
    renderComparePanel();
    renderChart();
    updateInitialBalanceInput();
  }

  function renderMonthNav() {
    dom.monthLabel.textContent = monthKeyToLabel(state.selectedMonth);
  }

  function getInitialBalance(monthKey) {
    return state.initialBalances[monthKey] || 0;
  }

  function renderBalance() {
    var monthTxs = getMonthTransactions(state.selectedMonth);
    var totalInc = 0;
    var totalExp = 0;
    monthTxs.forEach(function (tx) {
      if (tx.type === 'income') totalInc += tx.amount;
      else totalExp += tx.amount;
    });
    var available = getInitialBalance(state.selectedMonth) + totalInc - totalExp;
    dom.availableBalance.textContent = formatCLP(available, true);
  }

  function updateInitialBalanceInput() {
    dom.initialBalanceInput.value = getInitialBalance(state.selectedMonth).toLocaleString('es-CL');
    var mustLock = !isViewingCurrentMonth() && INITIAL_BALANCE_UNLOCKED_MONTH !== state.selectedMonth;
    dom.initialBalanceInput.readOnly = mustLock;
    dom.initialBalanceInput.classList.toggle('balance__input--locked', mustLock);
  }

  function renderIncome() {
    var monthTxs = getMonthTransactions(state.selectedMonth);
    var incomeTxs = monthTxs.filter(function (tx) { return tx.type === 'income'; });
    var total = 0;

    // Limpiar contenido previo de forma segura
    while (dom.incomeList.firstChild) {
      dom.incomeList.removeChild(dom.incomeList.firstChild);
    }

    if (incomeTxs.length === 0) {
      var emptyMsg = document.createElement('p');
      emptyMsg.classList.add('tx-group__empty');
      emptyMsg.textContent = 'No hay ingresos registrados este mes';
      dom.incomeList.appendChild(emptyMsg);
      dom.totalIncome.textContent = formatCLP(0);
      return;
    }

    var fragment = document.createDocumentFragment();

    incomeTxs.forEach(function (tx) {
      total += tx.amount;

      var item = document.createElement('div');
      item.classList.add('tx-item');
      item.setAttribute('data-id', tx.id);

      var info = document.createElement('div');
      info.classList.add('tx-item__info');

      var catSpan = document.createElement('span');
      catSpan.classList.add('tx-item__category');
      catSpan.textContent = tx.category;
      info.appendChild(catSpan);

      if (tx.description) {
        var descP = document.createElement('p');
        descP.classList.add('tx-item__desc');
        descP.textContent = tx.description;
        info.appendChild(descP);
      }

      var amountSpan = document.createElement('span');
      amountSpan.classList.add('tx-item__amount');
      amountSpan.classList.add('tx-item__amount--income');
      amountSpan.textContent = formatCLP(tx.amount);

      var deleteBtn = document.createElement('button');
      deleteBtn.classList.add('tx-item__delete');
      deleteBtn.setAttribute('data-action', 'deleteTx');
      deleteBtn.setAttribute('title', 'Eliminar');
      deleteBtn.setAttribute('aria-label', 'Eliminar');
      deleteBtn.textContent = '✕';

      item.appendChild(info);
      item.appendChild(amountSpan);
      item.appendChild(deleteBtn);
      fragment.appendChild(item);
    });

    dom.incomeList.appendChild(fragment);
    dom.totalIncome.textContent = formatCLP(total);
  }

  function renderExpenses() {
    var monthTxs = getMonthTransactions(state.selectedMonth);
    var expenseTxs = monthTxs.filter(function (tx) { return tx.type === 'expense'; });
    var total = 0;

    // Limpiar contenido previo de forma segura
    while (dom.expenseList.firstChild) {
      dom.expenseList.removeChild(dom.expenseList.firstChild);
    }

    if (expenseTxs.length === 0) {
      var emptyMsg = document.createElement('p');
      emptyMsg.classList.add('tx-group__empty');
      emptyMsg.textContent = 'No hay gastos registrados este mes';
      dom.expenseList.appendChild(emptyMsg);
      dom.totalExpenses.textContent = formatCLP(0);
      return;
    }

    var fragment = document.createDocumentFragment();

    expenseTxs.forEach(function (tx) {
      total += tx.amount;

      var item = document.createElement('div');
      item.classList.add('tx-item');
      item.setAttribute('data-id', tx.id);

      var info = document.createElement('div');
      info.classList.add('tx-item__info');

      var catSpan = document.createElement('span');
      catSpan.classList.add('tx-item__category');
      catSpan.textContent = tx.category;
      info.appendChild(catSpan);

      if (tx.description) {
        var descP = document.createElement('p');
        descP.classList.add('tx-item__desc');
        descP.textContent = tx.description;
        info.appendChild(descP);
      }

      var amountSpan = document.createElement('span');
      amountSpan.classList.add('tx-item__amount');
      amountSpan.classList.add('tx-item__amount--expense');
      amountSpan.textContent = formatCLP(tx.amount);

      var deleteBtn = document.createElement('button');
      deleteBtn.classList.add('tx-item__delete');
      deleteBtn.setAttribute('data-action', 'deleteTx');
      deleteBtn.setAttribute('title', 'Eliminar');
      deleteBtn.setAttribute('aria-label', 'Eliminar');
      deleteBtn.textContent = '✕';

      item.appendChild(info);
      item.appendChild(amountSpan);
      item.appendChild(deleteBtn);
      fragment.appendChild(item);
    });

    dom.expenseList.appendChild(fragment);
    dom.totalExpenses.textContent = formatCLP(total);
  }

  function renderComparePanel() {
    dom.comparePanel.setAttribute('hidden', '');
    dom.toggleCompare.classList.remove('chart__compare-btn--active');

    if (state.compareActive) {
      dom.comparePanel.removeAttribute('hidden');
      dom.compareMonthLabel.textContent = monthKeyToLabel(state.compareMonth);
      dom.toggleCompare.classList.add('chart__compare-btn--active');
    }
  }

  // Paleta de colores para el donut
  var DONUT_COLORS = [
    '#d946ef', '#06b6d4', '#10b981', '#f59e0b', '#ef4444',
    '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#6366f1',
    '#84cc16', '#e879f9', '#22d3ee', '#34d399', '#fbbf24'
  ];

  function getExpenseTotals(monthKey) {
    var txs = getMonthTransactions(monthKey).filter(function (tx) { return tx.type === 'expense'; });
    var totals = {};
    txs.forEach(function (tx) {
      if (!totals[tx.category]) totals[tx.category] = 0;
      totals[tx.category] += tx.amount;
    });
    return totals;
  }

  function buildDonutSVG(totals, size, label, idSuffix) {
    var cats = Object.keys(totals).sort(function (a, b) { return totals[b] - totals[a]; });
    var total = cats.reduce(function (s, c) { return s + totals[c]; }, 0);
    if (total === 0 || cats.length === 0) return null;

    idSuffix = idSuffix || 'main';

    var cx      = size / 2;
    var cy      = size / 2;
    var R       = size * 0.43;        // radio exterior
    var r       = size * 0.29;        // radio interior (hueco)
    var strokeW = R - r;              // grosor del anillo
    var rMid    = r + strokeW / 2;    // radio de trazo
    var circ    = 2 * Math.PI * rMid;

    // SVG filter para el glow de cada segmento (suave y contenido)
    var filterId = 'glow-' + idSuffix;
    var defs =
      '<defs>' +
        '<filter id="' + filterId + '" x="-25%" y="-25%" width="150%" height="150%">' +
          '<feGaussianBlur in="SourceGraphic" stdDeviation="2.5" result="blur"/>' +
        '</filter>' +
      '</defs>';

    var glowParts = [];   
    var mainParts = [];   
    // Empezamos en 0. Rotaremos TODO el grupo -90 grados para que el 0 sea a las 12 en punto.
    // Esto evita el bug donde los segmentos se cortan al pasar por el inicio del path.
    var offset = 0;  

    cats.forEach(function (cat, i) {
      var pct     = totals[cat] / total;
      var dashArr = pct * circ;
      if (dashArr <= 0) return; // omitir categorías en 0
      
      var dashOff = -offset;
      var color   = DONUT_COLORS[i % DONUT_COLORS.length];
      var delay   = (i * 0.08).toFixed(2) + 's';

      // Glow (brillo suave, bien contenido)
      glowParts.push(
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + rMid + '"' +
        ' fill="none" stroke="' + color + '" stroke-width="' + (strokeW * 1.4).toFixed(1) + '"' +
        ' stroke-linecap="butt"' +
        ' stroke-dasharray="' + dashArr.toFixed(2) + ' ' + circ.toFixed(2) + '"' +
        ' stroke-dashoffset="' + dashOff.toFixed(2) + '"' +
        ' opacity="0.15" filter="url(#' + filterId + ')"' +
        ' class="donut__glow" style="animation-delay:' + delay + '"/>'
      );

      // Segmento principal (uno al lado de otro, stroke-linecap: butt sin espacios)
      mainParts.push(
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + rMid + '"' +
        ' fill="none" stroke="' + color + '" stroke-width="' + strokeW + '"' +
        ' stroke-linecap="butt"' +
        ' stroke-dasharray="' + dashArr.toFixed(2) + ' ' + circ.toFixed(2) + '"' +
        ' stroke-dashoffset="' + dashOff.toFixed(2) + '"' +
        ' class="donut__slice" style="animation-delay:' + delay + '"/>'
      );

      offset += dashArr;
    });

    // Círculo interior: cubre exactamente el hueco de la donut
    var holeR   = r + 2; 
    var innerEl =
      '<circle cx="' + cx + '" cy="' + cy + '" r="' + holeR.toFixed(1) + '"' +
      ' fill="rgba(0,0,0,0.15)"/>' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="' + (holeR - 2).toFixed(1) + '"' +
      ' fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>';

    // Texto central
    var fsLabel  = Math.round(size * 0.082);
    var fsAmount = Math.round(size * 0.07);

    var textEl =
      '<text x="' + cx + '" y="' + (cy - fsLabel * 0.45).toFixed(1) + '"' +
      ' text-anchor="middle" class="donut__center-label" font-size="' + fsLabel + '">' +
        sanitizeString(label) +
      '</text>' +
      '<text x="' + cx + '" y="' + (cy + fsAmount * 1.2).toFixed(1) + '"' +
      ' text-anchor="middle" class="donut__center-amount" font-size="' + fsAmount + '">' +
        sanitizeString(formatCLP(total)) +
      '</text>';

    return {
      svg:
        '<svg class="donut__svg" width="' + size + '" height="' + size +
        '" viewBox="0 0 ' + size + ' ' + size + '">' +
          defs +
          // Pista de fondo
          '<circle cx="' + cx + '" cy="' + cy + '" r="' + rMid +
          '" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="' + strokeW + '"/>' +
          // Grupo rotado a las 12 en punto
          '<g transform="rotate(-90, ' + cx + ', ' + cy + ')">' +
            glowParts.join('') +
            mainParts.join('') +
          '</g>' +
          innerEl +
          textEl +
        '</svg>',
      cats:  cats,
      total: total
    };
  }

  function renderChart() {
    var isComparing = state.compareActive === true;
    dom.chartLegend.setAttribute('hidden', '');

    var primaryTotals = getExpenseTotals(state.selectedMonth);
    var compareTotals = isComparing ? getExpenseTotals(state.compareMonth) : null;

    var allCats = Object.keys(primaryTotals);
    if (isComparing && compareTotals) {
      Object.keys(compareTotals).forEach(function (cat) {
        if (allCats.indexOf(cat) === -1) allCats.push(cat);
      });
    }

    if (allCats.length === 0) {
      dom.chartBars.innerHTML = '<p class="tx-group__empty">No hay gastos para mostrar</p>';
      return;
    }

    // ---- MODO SIMPLE (un solo mes) ----
    if (!isComparing) {
      var result = buildDonutSVG(primaryTotals, 280, 'Gastos', 'p');
      if (!result) {
        dom.chartBars.innerHTML = '<p class="tx-group__empty">No hay gastos para mostrar</p>';
        return;
      }
      var legendHTML = '';
      result.cats.forEach(function (cat, i) {
        var pct   = ((primaryTotals[cat] / result.total) * 100).toFixed(1);
        var color = DONUT_COLORS[i % DONUT_COLORS.length];
        legendHTML +=
          '<div class="donut-legend__item">' +
            '<span class="donut-legend__pill" style="background:' + color + ';box-shadow:0 0 8px ' + color + '66"></span>' +
            '<span class="donut-legend__cat">' + sanitizeString(cat) + '</span>' +
            '<span class="donut-legend__amount">' + sanitizeString(formatCLP(primaryTotals[cat])) + '</span>' +
            '<span class="donut-legend__pct">' + pct + '%</span>' +
          '</div>';
      });
      dom.chartBars.innerHTML =
        '<div class="donut__wrapper">' +
          result.svg +
          '<div class="donut-legend">' + legendHTML + '</div>' +
        '</div>';

    // ---- MODO COMPARACIÓN (dos donuts) ----
    } else {
      dom.chartLegend.removeAttribute('hidden');
      dom.chartLegend.innerHTML =
        '<div class="chart__legend-item">' +
          '<span class="chart__legend-swatch chart__legend-swatch--primary"></span>' +
          sanitizeString(monthKeyToLabel(state.selectedMonth)) +
        '</div>' +
        '<div class="chart__legend-item">' +
          '<span class="chart__legend-swatch chart__legend-swatch--compare"></span>' +
          sanitizeString(monthKeyToLabel(state.compareMonth)) +
        '</div>';

      var resA = buildDonutSVG(primaryTotals, 210, monthKeyToLabel(state.selectedMonth).split(' ')[0], 'ca');
      var resB = buildDonutSVG(compareTotals || {}, 210, monthKeyToLabel(state.compareMonth).split(' ')[0], 'cb');
      var emptyMini = '<div class="donut__empty-mini"><p class="tx-group__empty" style="font-size:0.75rem">Sin datos</p></div>';

      var allCatsSorted = allCats.slice().sort(function (a, b) {
        return ((primaryTotals[b] || 0) + (compareTotals ? (compareTotals[b] || 0) : 0)) -
               ((primaryTotals[a] || 0) + (compareTotals ? (compareTotals[a] || 0) : 0));
      });

      var compLeg = '';
      allCatsSorted.forEach(function (cat, i) {
        var vA = primaryTotals[cat] || 0;
        var vB = compareTotals ? (compareTotals[cat] || 0) : 0;
        var color = DONUT_COLORS[i % DONUT_COLORS.length];
        compLeg +=
          '<div class="donut-legend__item donut-legend__item--compare">' +
            '<span class="donut-legend__pill" style="background:' + color + ';box-shadow:0 0 8px ' + color + '66"></span>' +
            '<span class="donut-legend__cat">' + sanitizeString(cat) + '</span>' +
            '<span class="donut-legend__amount">' + sanitizeString(formatCLP(vA)) + '</span>' +
            '<span class="donut-legend__amount donut-legend__amount--compare">' + sanitizeString(formatCLP(vB)) + '</span>' +
          '</div>';
      });

      dom.chartBars.innerHTML =
        '<div class="donut__wrapper donut__wrapper--compare">' +
          '<div class="donut__pair">' +
            (resA ? resA.svg : emptyMini) +
            (resB ? resB.svg : emptyMini) +
          '</div>' +
          '<div class="donut-legend">' + compLeg + '</div>' +
        '</div>';
    }
  }

  // ============================================================
  // TRANSACTIONS
  // ============================================================

  function addTransaction(type) {
    var title = type === 'income' ? 'Agregar Ingreso' : 'Agregar Gasto';
    // Categorías ahora son objetos {_id, nombre}
    var categories = type === 'income' ? state.incomeCategories : state.expenseCategories;
    var catOptions = '';

    if (categories.length === 0) {
      catOptions = '<option value="">— Sin categorías disponibles —</option>';
    } else {
      categories.forEach(function (cat) {
        catOptions += '<option value="' + sanitizeString(cat.nombre) + '">' + sanitizeString(cat.nombre) + '</option>';
      });
    }

    var bodyHtml =
      '<div class="form-group">' +
        '<label class="form-label" for="txCategory">Categoría</label>' +
        '<select class="form-select" id="txCategory">' + catOptions + '</select>' +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label" for="txAmount">Monto ($)</label>' +
        '<input class="form-input" type="text" id="txAmount" inputmode="numeric" placeholder="Ej: 150000" autocomplete="off">' +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label" for="txDesc">Descripción (opcional)</label>' +
        '<input class="form-input" type="text" id="txDesc" placeholder="Ej: Sueldo de junio" autocomplete="off" maxlength="100">' +
      '</div>' +
      '<div class="form-actions">' +
        '<button class="btn btn--ghost" id="modalCancel">Cancelar</button>' +
        '<button class="btn ' + (type === 'income' ? 'btn--primary' : 'btn--danger') + '" id="modalSave">Guardar</button>' +
      '</div>';

    openModal(title, bodyHtml);

    document.getElementById('modalSave').addEventListener('click', function () {
      var catEl  = document.getElementById('txCategory');
      var amtEl  = document.getElementById('txAmount');
      var descEl = document.getElementById('txDesc');

      var category   = catEl.value;
      var rawAmount  = amtEl.value.replace(/\./g, '').replace(/,/g, '');
      var amount     = validateAmount(rawAmount);
      var description = descEl.value.trim();

      if (!category) { showToast('Selecciona una categoría'); return; }
      if (amount === null || amount <= 0) { showToast('Ingresa un monto válido mayor a 0'); return; }
      if (description && !VALID_TEXT_REGEX.test(description)) {
        showToast('La descripción contiene caracteres no permitidos');
        return;
      }

      // Deshabilitar el botón para evitar doble clic
      var saveBtn = document.getElementById('modalSave');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando...';

      var payload = {
        tipo:        type === 'income' ? 'ingreso' : 'gasto',
        categoria:   category,
        monto:       amount,
        descripcion: description,
        mes:         state.selectedMonth,
        fecha:       buildDateForMonth(state.selectedMonth)
      };

      authFetch('/api/transacciones', {
        method: 'POST',
        body: JSON.stringify(payload)
      })
        .then(function (res) {
          if (!res.ok) throw new Error('Error ' + res.status);
          return res.json();
        })
        .then(function (data) {
          var tx = data.transaccion;
          // Agregar al state local con el _id de MongoDB
          state.transactions.push({
            id:          tx._id,
            type:        tx.tipo === 'ingreso' ? 'income' : 'expense',
            category:    tx.categoria,
            amount:      tx.monto,
            description: tx.descripcion || '',
            date:        resolveTransactionDate(tx)
          });
          render();
          closeModal();
          showToast((type === 'income' ? 'Ingreso' : 'Gasto') + ' registrado correctamente');
        })
        .catch(function (err) {
          console.error('[API] Error al guardar transacción:', err.message);
          showToast('❌ Error al guardar. Verifica que el backend esté activo.');
          if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Guardar'; }
        });
    });

    document.getElementById('modalCancel').addEventListener('click', closeModal);

    var amtField = document.getElementById('txAmount');
    amtField.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); document.getElementById('modalSave').click(); }
    });
  }

  function deleteTransaction(id) {
    authFetch('/api/transacciones/' + id, { method: 'DELETE' })
      .then(function (res) {
        if (!res.ok) throw new Error('Error ' + res.status);
        return res.json();
      })
      .then(function () {
        state.transactions = state.transactions.filter(function (tx) { return tx.id !== id; });
        render();
        showToast('Registro eliminado');
      })
      .catch(function (err) {
        console.error('[API] Error al eliminar transacción:', err.message);
        showToast('❌ Error al eliminar. Verifica que el backend esté activo.');
      });
  }

  function clearAllMonthExpenses() {
    var expenseTxs = getMonthTransactions(state.selectedMonth).filter(function (tx) {
      return tx.type === 'expense';
    });

    if (expenseTxs.length === 0) {
      showToast('No hay gastos para eliminar este mes');
      return;
    }

    var monthName = monthKeyToLabel(state.selectedMonth);

    function executeClear() {
      authFetch('/api/transacciones/mes/' + state.selectedMonth + '/tipo/gasto', { method: 'DELETE' })
        .then(function (res) {
          if (!res.ok) throw new Error('Error ' + res.status);
          return res.json();
        })
        .then(function () {
          state.transactions = state.transactions.filter(function (tx) {
            return !(tx.type === 'expense' && isSameMonth(tx, state.selectedMonth));
          });
          render();
          showToast('Todos los gastos de ' + monthName + ' fueron eliminados');
        })
        .catch(function (err) {
          console.error('[API] Error al eliminar gastos:', err.message);
          showToast('❌ Error al eliminar. Verifica que el backend esté activo.');
        });
    }

    if (!isViewingCurrentMonth()) {
      confirmNonCurrentMonth('eliminar todos los gastos', executeClear);
      return;
    }

    if (!confirm('¿Estás seguro de que deseas eliminar TODOS los gastos de ' + monthName + '?')) return;
    executeClear();
  }

  // ============================================================
  // CATEGORIES
  // ============================================================

  // Categorías ahora son objetos {_id, nombre, tipo}
  function manageCategories(type) {
    var title = type === 'income' ? 'Administrar Categorías de Ingresos' : 'Administrar Categorías de Gastos';
    var categories = type === 'income' ? state.incomeCategories : state.expenseCategories;
    var listHtml = '';

    if (categories.length === 0) {
      listHtml = '<p style="color:var(--text-muted);font-size:0.82rem;text-align:center;padding:12px 0;">No hay categorías creadas</p>';
    } else {
      categories.forEach(function (cat) {
        listHtml +=
          '<div class="cat-item" data-cat-id="' + sanitizeString(cat._id) + '" data-cat="' + sanitizeString(cat.nombre) + '">' +
            '<span class="cat-item__name">' + sanitizeString(cat.nombre) + '</span>' +
            '<div class="cat-item__actions">' +
              '<button class="cat-item__btn" data-action="editCat" title="Editar">✏️</button>' +
              '<button class="cat-item__btn cat-item__btn--delete" data-action="deleteCat" title="Eliminar">🗑️</button>' +
            '</div>' +
          '</div>';
      });
    }

    var bodyHtml =
      '<div class="cat-list">' + listHtml + '</div>' +
      '<div class="cat-add">' +
        '<input class="form-input" type="text" id="newCatName" placeholder="Nueva categoría..." maxlength="30" autocomplete="off">' +
        '<button class="btn ' + (type === 'income' ? 'btn--primary' : 'btn--danger') + '" id="addCatBtn">Agregar</button>' +
      '</div>';

    openModal(title, bodyHtml);
    setupCategoryEvents(type);
  }

  function setupCategoryEvents(type) {
    var addBtn    = document.getElementById('addCatBtn');
    var input     = document.getElementById('newCatName');
    var categories = type === 'income' ? state.incomeCategories : state.expenseCategories;

    function addNewCat() {
      var name = input.value.trim();
      if (!name) { showToast('Ingresa un nombre para la categoría'); return; }
      if (!VALID_TEXT_REGEX.test(name)) { showToast('El nombre contiene caracteres no permitidos'); return; }
      var exists = categories.some(function (c) { return c.nombre === name; });
      if (exists) { showToast('Esa categoría ya existe'); return; }

      addBtn.disabled = true;
      authFetch('/api/categorias', {
        method: 'POST',
        body: JSON.stringify({ nombre: name, tipo: type === 'income' ? 'ingreso' : 'gasto' })
      })
        .then(function (res) { if (!res.ok) throw new Error('Error ' + res.status); return res.json(); })
        .then(function (data) {
          categories.push(data.categoria);
          render();
          closeModal();
          showToast('Categoría agregada');
          manageCategories(type);
        })
        .catch(function (err) {
          console.error('[API] Error al agregar categoría:', err.message);
          showToast('❌ Error al agregar categoría');
          addBtn.disabled = false;
        });
    }

    addBtn.addEventListener('click', addNewCat);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addNewCat(); }
    });

    var items = document.querySelectorAll('.cat-item');
    items.forEach(function (item) {
      var catId   = item.getAttribute('data-cat-id');
      var catName = item.getAttribute('data-cat');

      var editBtn = item.querySelector('[data-action="editCat"]');
      if (editBtn) {
        editBtn.addEventListener('click', function () {
          var nameSpan    = item.querySelector('.cat-item__name');
          var currentName = nameSpan.textContent;
          nameSpan.innerHTML = '<input class="cat-edit-input" type="text" value="' + sanitizeString(currentName) + '" maxlength="30">';
          var editInput = nameSpan.querySelector('.cat-edit-input');
          editInput.focus(); editInput.select();
          var saving = false;

          function saveEdit() {
            if (saving) return;
            var newName = editInput.value.trim();
            if (!newName) { showToast('El nombre no puede estar vacío'); editInput.focus(); return; }
            if (!VALID_TEXT_REGEX.test(newName)) { showToast('El nombre contiene caracteres no permitidos'); editInput.focus(); return; }
            var exists = categories.some(function (c) { return c.nombre === newName && c._id !== catId; });
            if (exists) { showToast('Esa categoría ya existe'); editInput.focus(); return; }
            saving = true;

            authFetch('/api/categorias/' + catId, {
              method: 'PUT',
              body: JSON.stringify({ nombre: newName })
            })
              .then(function (res) { if (!res.ok) throw new Error('Error ' + res.status); return res.json(); })
              .then(function (data) {
                // Actualizar también las transacciones en el state local
                state.transactions.forEach(function (tx) {
                  if (tx.type === type && tx.category === currentName) tx.category = newName;
                });
                var idx = categories.findIndex(function (c) { return c._id === catId; });
                if (idx !== -1) categories[idx].nombre = newName;
                render(); closeModal(); showToast('Categoría actualizada'); manageCategories(type);
              })
              .catch(function (err) {
                console.error('[API] Error al editar categoría:', err.message);
                showToast('❌ Error al actualizar categoría');
                nameSpan.textContent = currentName;
              });
          }

          editInput.addEventListener('blur', saveEdit);
          editInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); saveEdit(); }
            if (e.key === 'Escape') { nameSpan.textContent = currentName; }
          });
        });
      }

      var deleteBtn = item.querySelector('[data-action="deleteCat"]');
      if (deleteBtn) {
        deleteBtn.addEventListener('click', function () {
          if (categories.length <= 1) { showToast('Debe haber al menos una categoría'); return; }
          var count = 0;
          state.transactions.forEach(function (tx) {
            if (tx.type === type && tx.category === catName) count++;
          });
          var msg = '¿Eliminar "' + catName + '"?';
          if (count > 0) msg += ' ' + count + ' registro(s) pasarán a la primera categoría disponible.';
          if (!confirm(msg)) return;

          authFetch('/api/categorias/' + catId, { method: 'DELETE' })
            .then(function (res) { if (!res.ok) throw new Error('Error ' + res.status); return res.json(); })
            .then(function () {
              var idx = categories.findIndex(function (c) { return c._id === catId; });
              if (idx !== -1) categories.splice(idx, 1);
              var fallback = categories.length > 0 ? categories[0].nombre : 'Sin categoría';
              state.transactions.forEach(function (tx) {
                if (tx.type === type && tx.category === catName) tx.category = fallback;
              });
              render(); closeModal(); showToast('Categoría eliminada'); manageCategories(type);
            })
            .catch(function (err) {
              console.error('[API] Error al eliminar categoría:', err.message);
              showToast('❌ Error al eliminar categoría');
            });
        });
      }
    });
  }

  // ============================================================
  // MODAL
  // ============================================================

  function openModal(title, bodyContent, options) {
    options = options || {};
    if (MODAL_CLOSE_TIMER) {
      clearTimeout(MODAL_CLOSE_TIMER);
      MODAL_CLOSE_TIMER = null;
    }
    MODAL_LOCKED = Boolean(options.locked);
    dom.modalTitle.textContent = title;

    if (dom.modalContent) {
      dom.modalContent.classList.toggle('modal--wide', Boolean(options.wide));
      dom.modalContent.classList.toggle('modal--locked', MODAL_LOCKED);
    }

    while (dom.modalBody.firstChild) {
      dom.modalBody.removeChild(dom.modalBody.firstChild);
    }
    if (typeof bodyContent === 'string') {
      dom.modalBody.innerHTML = bodyContent;
    } else if (bodyContent) {
      dom.modalBody.appendChild(bodyContent);
    }

    dom.modalOverlay.removeAttribute('hidden');
    // Trigger reflow for transition
    void dom.modalOverlay.offsetWidth;
    dom.modalOverlay.classList.add('modal-overlay--open');
    document.body.style.overflow = 'hidden';
  }

  var MODAL_EVENTS_BOUND = false;

  function initModalBase() {
    dom.modalOverlay   = document.getElementById('modalOverlay');
    dom.modalContent   = document.getElementById('modalContent');
    dom.modalTitle     = document.getElementById('modalTitle');
    dom.modalBody      = document.getElementById('modalBody');
    dom.modalClose     = document.getElementById('modalClose');
    dom.toastContainer = document.getElementById('toastContainer');

    if (MODAL_EVENTS_BOUND || !dom.modalOverlay) return;
    MODAL_EVENTS_BOUND = true;

    dom.modalClose.addEventListener('click', function () { closeModal(false); });
    dom.modalOverlay.addEventListener('click', function (e) {
      if (e.target === dom.modalOverlay) closeModal(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && dom.modalOverlay.classList.contains('modal-overlay--open')) {
        closeModal(false);
      }
    });
  }

  function closeModal(force) {
    if (MODAL_LOCKED && !force) return;
    clearRecoveryTimer();
    hideAllPasswords(dom.modalBody);
    MODAL_LOCKED = false;
    dom.modalOverlay.classList.remove('modal-overlay--open');
    document.body.style.overflow = '';
    if (MODAL_CLOSE_TIMER) clearTimeout(MODAL_CLOSE_TIMER);
    MODAL_CLOSE_TIMER = setTimeout(function () {
      MODAL_CLOSE_TIMER = null;
      dom.modalOverlay.setAttribute('hidden', '');
      if (dom.modalContent) {
        dom.modalContent.classList.remove('modal--wide');
        dom.modalContent.classList.remove('modal--locked');
      }
    }, 250);
  }

  // ============================================================
  // TOAST
  // ============================================================

  function showToast(message) {
    var toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    dom.toastContainer.appendChild(toast);

    setTimeout(function () {
      toast.classList.add('toast--out');
      setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 300);
    }, 2500);
  }

  // ============================================================
  // EVENT HANDLING
  // ============================================================

  function setupEvents() {
    if (EVENTS_INITIALIZED) return;
    EVENTS_INITIALIZED = true;

    // Volver al mes actual desde el banner de advertencia
    if (dom.goCurrentMonthBtn) {
      dom.goCurrentMonthBtn.addEventListener('click', function () {
        setSelectedMonth(getCurrentMonthKey());
      });
    }

    // Initial balance (protegido cuando se visualiza un mes distinto al actual)
    dom.initialBalanceInput.addEventListener('focus', function () {
      if (!isViewingCurrentMonth() && INITIAL_BALANCE_UNLOCKED_MONTH !== state.selectedMonth) {
        this.blur();
        confirmNonCurrentMonth('editar el saldo inicial', function () {
          INITIAL_BALANCE_UNLOCKED_MONTH = state.selectedMonth;
          dom.initialBalanceInput.readOnly = false;
          dom.initialBalanceInput.classList.remove('balance__input--locked');
          dom.initialBalanceInput.focus();
        });
        return;
      }

      var raw = this.value.replace(/\./g, '').replace(/,/g, '');
      if (!raw || Number(raw) === 0) {
        this.value = '';
      } else {
        // Select existing value for faster replacement
        try { this.select(); } catch (e) {}
      }
    });

    dom.initialBalanceInput.addEventListener('blur', function () {
      if (!isViewingCurrentMonth() && INITIAL_BALANCE_UNLOCKED_MONTH !== state.selectedMonth) {
        updateInitialBalanceInput();
        return;
      }

      var raw = this.value.replace(/\./g, '').replace(/,/g, '');
      var val = validateAmount(raw);
      if (val === null) val = 0;

      var prevVal = getInitialBalance(state.selectedMonth);
      INITIAL_BALANCE_UNLOCKED_MONTH = null;

      if (val === prevVal) {
        updateInitialBalanceInput();
        return;
      }

      state.initialBalances[state.selectedMonth] = val;
      render();
      // Persistir en MongoDB
      authFetch('/api/saldos/' + state.selectedMonth, {
        method: 'PUT',
        body: JSON.stringify({ monto: val })
      })
        .then(function (res) { if (!res.ok) throw new Error('Error ' + res.status); })
        .catch(function (err) {
          console.warn('[API] Error al guardar saldo inicial:', err.message);
          showToast('⚠️ Error al guardar saldo en el servidor');
        });
    });

    dom.initialBalanceInput.addEventListener('keydown', function (e) {
      if (this.readOnly) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        this.blur();
      }
    });

    // Allow only numbers and basic keys in balance input
    dom.initialBalanceInput.addEventListener('keydown', function (e) {
      if (this.readOnly) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        return;
      }
      if (e.key === 'Enter') return;
      if (!/^[0-9]$/.test(e.key)) {
        e.preventDefault();
      }
    });


    // ---- Selector de mes (dropdown) ----
    function getPickerYear() {
      return parseInt(state.selectedMonth.split('-')[0], 10);
    }

    function buildMonthDropdown() {
      var year   = getPickerYear();
      var selMon = parseInt(state.selectedMonth.split('-')[1], 10) - 1;
      dom.monthDropdown.innerHTML = '';

      // Fila del año dentro del dropdown
      var yearRow = document.createElement('div');
      yearRow.className = 'month-picker__year-row';

      var btnPY = document.createElement('button');
      btnPY.className = 'month-picker__year-btn';
      btnPY.textContent = '‹';
      btnPY.addEventListener('click', function (e) {
        e.stopPropagation();
        var p = parseMonthKey(state.selectedMonth);
        setSelectedMonth((p.year - 1) + '-' + String(p.month + 1).padStart(2, '0'));
        buildMonthDropdown();
      });

      var yearSpan = document.createElement('span');
      yearSpan.className = 'month-picker__year-label';
      yearSpan.textContent = year;

      var btnNY = document.createElement('button');
      btnNY.className = 'month-picker__year-btn';
      btnNY.textContent = '›';
      btnNY.addEventListener('click', function (e) {
        e.stopPropagation();
        var p = parseMonthKey(state.selectedMonth);
        setSelectedMonth((p.year + 1) + '-' + String(p.month + 1).padStart(2, '0'));
        buildMonthDropdown();
      });

      yearRow.appendChild(btnPY);
      yearRow.appendChild(yearSpan);
      yearRow.appendChild(btnNY);
      dom.monthDropdown.appendChild(yearRow);

      // Grid de 12 meses
      var grid = document.createElement('div');
      grid.className = 'month-picker__grid';

      MONTHS.forEach(function (name, i) {
        var btn = document.createElement('button');
        btn.className = 'month-picker__month-btn' + (i === selMon ? ' month-picker__month-btn--active' : '');
        btn.textContent = name.substring(0, 3); // abrev 3 letras
        btn.title = name;
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          setSelectedMonth(year + '-' + String(i + 1).padStart(2, '0'));
          dom.monthDropdown.setAttribute('hidden', '');
          dom.monthPickerBtn.setAttribute('aria-expanded', 'false');
        });
        grid.appendChild(btn);
      });

      dom.monthDropdown.appendChild(grid);
    }

    dom.monthPickerBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var isOpen = !dom.monthDropdown.hasAttribute('hidden');
      if (isOpen) {
        dom.monthDropdown.setAttribute('hidden', '');
        dom.monthPickerBtn.setAttribute('aria-expanded', 'false');
      } else {
        buildMonthDropdown();
        dom.monthDropdown.removeAttribute('hidden');
        dom.monthPickerBtn.setAttribute('aria-expanded', 'true');
      }
    });

    if (dom.prevMonthBtn) {
      dom.prevMonthBtn.addEventListener('click', function () {
        setSelectedMonth(addMonths(state.selectedMonth, -1));
      });
    }

    if (dom.nextMonthBtn) {
      dom.nextMonthBtn.addEventListener('click', function () {
        setSelectedMonth(addMonths(state.selectedMonth, 1));
      });
    }

    // Cerrar dropdown al hacer clic fuera
    document.addEventListener('click', function () {
      if (!dom.monthDropdown.hasAttribute('hidden')) {
        dom.monthDropdown.setAttribute('hidden', '');
        dom.monthPickerBtn.setAttribute('aria-expanded', 'false');
      }
    });

    // Add transactions (con aviso previo obligatorio si no es el mes actual)
    dom.addIncome.addEventListener('click', function () {
      confirmNonCurrentMonth('agregar un ingreso', function () {
        addTransaction('income');
      }, { keepsModalOpen: true });
    });
    dom.addExpense.addEventListener('click', function () {
      confirmNonCurrentMonth('agregar un gasto', function () {
        addTransaction('expense');
      }, { keepsModalOpen: true });
    });

    // Clear all expenses button
    if (dom.clearAllExpenses) {
      dom.clearAllExpenses.addEventListener('click', clearAllMonthExpenses);
    }

    // Manage categories (con aviso previo obligatorio si no es el mes actual)
    dom.manageIncomeCats.addEventListener('click', function () {
      confirmNonCurrentMonth('crear, editar o eliminar categorías de ingresos', function () {
        manageCategories('income');
      }, { keepsModalOpen: true });
    });
    dom.manageExpenseCats.addEventListener('click', function () {
      confirmNonCurrentMonth('crear, editar o eliminar categorías de gastos', function () {
        manageCategories('expense');
      }, { keepsModalOpen: true });
    });

    // Compare toggle
    dom.toggleCompare.addEventListener('click', function () {
      state.compareActive = !state.compareActive;
      if (state.compareActive && !state.compareMonth) {
        state.compareMonth = addMonths(state.selectedMonth, -1);
      }
      saveState();
      render();
    });

    dom.comparePrev.addEventListener('click', function () {
      state.compareMonth = addMonths(state.compareMonth, -1);
      saveState();
      render();
    });

    dom.compareNext.addEventListener('click', function () {
      state.compareMonth = addMonths(state.compareMonth, 1);
      saveState();
      render();
    });

    // Event delegation for delete transaction buttons
    dom.incomeList.addEventListener('click', handleDeleteClick);
    dom.expenseList.addEventListener('click', handleDeleteClick);
  }

  function handleDeleteClick(e) {
    var btn = e.target.closest('[data-action="deleteTx"]');
    if (!btn) return;
    var item = btn.closest('.tx-item');
    if (!item) return;
    var id = item.getAttribute('data-id');
    if (!id) return;

    if (!isViewingCurrentMonth()) {
      confirmNonCurrentMonth('eliminar este registro', function () {
        deleteTransaction(id);
      });
      return;
    }

    if (confirm('¿Eliminar este registro?')) {
      deleteTransaction(id);
    }
  }

  // ============================================================
  // INDICADORES ECONÓMICOS DIARIOS (mindicador.cl API)
  // ============================================================
  function fetchEconomicIndicators() {
    if (!dom.indicatorsGrid) return;

    fetch('https://mindicador.cl/api')
      .then(function (response) {
        if (!response.ok) throw new Error('Error al consultar servidor');
        return response.json();
      })
      .then(function (data) {
        if (data && data.fecha) {
          var dateObj = new Date(data.fecha);
          var formattedDate = dateObj.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });
          if (dom.indicatorsDate) {
            dom.indicatorsDate.textContent = 'Chile (' + formattedDate + ')';
          }
        }
        renderIndicators(data);
      })
      .catch(function () {
        if (dom.indicatorsGrid) {
          dom.indicatorsGrid.innerHTML =
            '<div class="indicators__error">' +
              '⚠️ No se pudieron obtener los indicadores económicos en este momento.' +
            '</div>';
        }
      });
  }

  function renderIndicators(data) {
    var items = [
      { key: 'dolar', label: 'Dólar Observado', icon: '💵', prefix: '$', decimals: 2 },
      { key: 'uf', label: 'UF', icon: '🏠', prefix: '$', decimals: 2 },
      { key: 'euro', label: 'Euro', icon: '💶', prefix: '$', decimals: 2 },
      { key: 'utm', label: 'UTM', icon: '📊', prefix: '$', decimals: 0 },
      { key: 'ipc', label: 'IPC', icon: '📈', suffix: '%', decimals: 2 }
    ];

    var html = '';
    items.forEach(function (item) {
      var ind = data[item.key];
      if (!ind || typeof ind.valor !== 'number') return;
      var formattedVal = ind.valor.toLocaleString('es-CL', {
        minimumFractionDigits: item.decimals,
        maximumFractionDigits: item.decimals
      });
      var displayVal = (item.prefix ? item.prefix + ' ' : '') + formattedVal + (item.suffix ? item.suffix : '');

      html +=
        '<div class="indicator-card">' +
          '<div class="indicator-card__icon">' + item.icon + '</div>' +
          '<div class="indicator-card__content">' +
            '<span class="indicator-card__label">' + sanitizeString(item.label) + '</span>' +
            '<span class="indicator-card__val">' + sanitizeString(displayVal) + '</span>' +
          '</div>' +
        '</div>';
    });

    dom.indicatorsGrid.innerHTML = html;
  }

  // ============================================================
  // API: CARGA INICIAL DESDE MONGODB
  // ============================================================

  /**
   * Carga en paralelo transacciones, categorías y saldos desde el backend.
   * Si se pasa `progress`, actualiza la barra integrada del botón en lugar del overlay.
   */
  function initFromAPI(progress, onReady, onFail) {
    if (!progress) {
      showLoading();
    }

    var completedSteps = 0;
    function trackStep() {
      completedSteps += 1;
      if (progress) {
        // 4 pasos: /api/auth/me + 3 peticiones paralelas (68% -> 75% -> 82% -> 89% -> 96%)
        progress.advanceTo(68 + completedSteps * 7, 'Cargando tus finanzas...', 96);
      }
    }

    // Sincronizar perfil actualizado (nombre, foto, rol, cambio de clave obligatorio)
    authFetch('/api/auth/me')
      .then(function (r) {
        if (!r.ok) throw new Error('perfil');
        return r.json();
      })
      .then(function (me) {
        trackStep();
        setCurrentUser(me);
        persistAuthUser();
        updateHeaderUserUI();

        if (CURRENT_USER.debeCambiarPassword) {
          if (progress && onReady) {
            onReady();
            setTimeout(openForcedPasswordChangeModal, 320);
          } else {
            hideLoading();
            openForcedPasswordChangeModal();
          }
          return null;
        }

        return Promise.all([
          authFetch('/api/transacciones').then(function (r) { if (!r.ok) throw new Error('transacciones'); return r.json(); }).then(function (d) { trackStep(); return d; }),
          authFetch('/api/categorias').then(function (r) { if (!r.ok) throw new Error('categorias'); return r.json(); }).then(function (d) { trackStep(); return d; }),
          authFetch('/api/saldos').then(function (r) { if (!r.ok) throw new Error('saldos'); return r.json(); }).then(function (d) { trackStep(); return d; })
        ]);
      })
      .then(function (results) {
        if (!results) return;
        var transacciones = results[0];
        var categorias    = results[1];
        var saldos        = results[2];

        // Mapear transacciones al formato interno del frontend
        state.transactions = transacciones.map(function (tx) {
          return {
            id:          tx._id,
            type:        tx.tipo === 'ingreso' ? 'income' : 'expense',
            category:    tx.categoria,
            amount:      tx.monto,
            description: tx.descripcion || '',
            date:        resolveTransactionDate(tx)
          };
        });

        // Categorías como objetos {_id, nombre}
        state.incomeCategories  = categorias.filter(function (c) { return c.tipo === 'ingreso'; });
        state.expenseCategories = categorias.filter(function (c) { return c.tipo === 'gasto'; });

        // Si no hay categorías en DB, insertar las por defecto
        if (state.incomeCategories.length === 0) {
          seedDefaultCategories('ingreso', DEFAULT_INCOME_CATS);
        }
        if (state.expenseCategories.length === 0) {
          seedDefaultCategories('gasto', DEFAULT_EXPENSE_CATS);
        }

        // Saldos iniciales por mes
        state.initialBalances = {};
        saldos.forEach(function (s) {
          state.initialBalances[s.mes] = s.monto;
        });

        if (progress && onReady) {
          onReady();
        } else {
          hideLoading();
          render();
        }
        console.log('[API] Datos cargados desde MongoDB Atlas ✅');
      })
      .catch(function (err) {
        console.error('[API] Error al cargar datos:', err.message);
        if (progress && onFail) {
          onFail('No se pudieron cargar tus datos desde el servidor. Intenta nuevamente.');
        } else {
          showApiError('No se pudo conectar con el servidor. ¿Está corriendo node index.js?');
        }
      });
  }

  /**
   * Inserta categorías por defecto en MongoDB cuando la DB está vacía.
   */
  function seedDefaultCategories(tipo, nombres) {
    var cats = tipo === 'ingreso' ? state.incomeCategories : state.expenseCategories;
    nombres.forEach(function (nombre) {
      authFetch('/api/categorias', {
        method: 'POST',
        body: JSON.stringify({ nombre: nombre, tipo: tipo })
      })
        .then(function (r) { if (!r.ok) throw new Error('Error'); return r.json(); })
        .then(function (data) { cats.push(data.categoria); })
        .catch(function (err) { console.warn('[API] Error al insertar categoría por defecto:', err.message); });
    });
  }

  // ============================================================
  // INIT
  // ============================================================

  function init() {
    initModalBase();
    setupAuth();
    // Intentar restaurar sesión existente
    if (!tryRestoreSession()) {
      // No hay sesión — mostrar pantalla de login
      document.getElementById('authScreen').removeAttribute('hidden');
    }
  }

  document.addEventListener('DOMContentLoaded', init);

})();


