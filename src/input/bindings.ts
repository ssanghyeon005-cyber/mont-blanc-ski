import { DROP_ZONES } from '../config';
import { IS_MOBILE } from '../core/env';
import { clamp } from '../core/math';
import { isQualityId, type QualityId } from '../render/quality';
import type { SkierState } from '../skier/state';
import { dom, showToast } from '../ui/dom';
import { defaultSettings, saveControl, savedControl, type ControlMode, type Settings } from '../ui/settings';
import { Gyro, type GyroResult } from './gyro';
import type { InputState } from './input';

export interface GameActions {
  start(): void;
  spawn(zone: number): void;
  toggleSwitch(): void;
  cycleLighting(): void;
  cycleCamera(): void;
  cycleHud(): void;
  setQuality(q: QualityId): void;
  resize(): void;
}

export function bindControls(input: InputState, skier: SkierState, settings: Settings, game: GameActions): void {
  bindKeyboard(input, skier, settings, game);
  bindMouse(input, skier, game);
  bindTouch(input, skier, game);
  bindHudButtons(skier, settings, game);
  bindSettings(input, settings, game);
  bindControlMode(input, game);
  bindGamepadStatus();
  window.addEventListener('resize', () => game.resize());
}

const centerHead = (input: InputState): void => {
  input.centerHeadRequested = true;
  showToast('HEAD-LOOK CENTERED');
};

function toggleMute(settings: Settings): void {
  settings.muted = !settings.muted;
  dom.btnSound.classList.toggle('muted', settings.muted);
  dom.btnSound.textContent = settings.muted ? 'MUTED' : 'AUDIO';
  showToast(settings.muted ? 'AUDIO MUTED' : 'AUDIO READY');
}

function requestLookLock(): void {
  if (IS_MOBILE || document.pointerLockElement === dom.canvas) return;
  // Rejects when unavailable (iframes) or pressed too soon after Esc; mouse-move look still works.
  void Promise.resolve(dom.canvas.requestPointerLock?.()).catch(() => undefined);
}

function bindKeyboard(input: InputState, skier: SkierState, settings: Settings, game: GameActions): void {
  const actions: Record<string, () => void> = {
    KeyL: () => centerHead(input),
    KeyX: () => game.toggleSwitch(),
    KeyQ: () => (input.poleLeftPulse = true),
    KeyE: () => (input.poleRightPulse = true),
    KeyR: () => game.spawn(skier.zoneIndex),
    KeyC: () => game.cycleCamera(),
    KeyT: () => game.cycleLighting(),
    KeyM: () => toggleMute(settings),
    KeyO: () => dom.settingsPanel.classList.toggle('open'),
    KeyH: () => game.cycleHud(),
    Escape: () => dom.settingsPanel.classList.remove('open'),
  };
  DROP_ZONES.slice(0, 10).forEach((_, i) => (actions[`Digit${(i + 1) % 10}`] = () => game.spawn(i)));

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') e.preventDefault();
    input.keys.add(e.code);
    if (!e.repeat) actions[e.code]?.();
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && input.keys.has('Space')) input.popReleased = true;
    input.keys.delete(e.code);
  });
  window.addEventListener('blur', () => input.releaseAll());
}

function bindMouse(input: InputState, skier: SkierState, game: GameActions): void {
  dom.canvas.addEventListener('mousedown', (e) => {
    if (e.button === 1) {
      e.preventDefault();
      centerHead(input);
    } else if (e.button === 0) {
      game.start();
      dom.settingsPanel.classList.remove('open');
      requestLookLock();
    }
  });
  if (!IS_MOBILE) {
    dom.startOverlay.addEventListener('click', () => {
      game.start();
      requestLookLock();
    });
  }
  document.addEventListener('pointerlockchange', () => {
    input.pointerLocked = document.pointerLockElement === dom.canvas;
    dom.lockHint.classList.toggle('locked', input.pointerLocked);
    dom.lockHint.textContent = input.pointerLocked
      ? 'FREE HEAD-LOOK LOCKED · ESC CURSOR · L CENTER'
      : 'MOVE MOUSE TO LOOK AROUND · CLICK SNOW TO LOCK VIEW';
  });

  let last: { x: number; y: number } | null = null;
  window.addEventListener('mousemove', (e) => {
    if (input.pointerLocked) {
      input.lookDeltaX += e.movementX;
      input.lookDeltaY += e.movementY;
    } else if (skier.started && !IS_MOBILE && !dom.settingsPanel.classList.contains('open')) {
      if (last) {
        input.lookDeltaX += clamp(e.clientX - last.x, -40, 40) * 0.42;
        input.lookDeltaY += clamp(e.clientY - last.y, -40, 40) * 0.42;
      }
      last = { x: e.clientX, y: e.clientY };
    }
  });
}

/** Travel of the on-screen stick, in CSS pixels. */
const STICK_REACH = 54;

/** The stick waits in its corner, but takes hold wherever the thumb lands on the left half. */
function moveStick(center: { x: number; y: number } | null, dx = 0, dy = 0): void {
  const { stick, stickKnob } = dom;
  stick.classList.toggle('held', center !== null);
  if (center) {
    stick.style.left = `${center.x}px`;
    stick.style.top = `${center.y}px`;
  } else {
    stick.style.left = stick.style.top = '';
  }
  const far = Math.max(1, Math.hypot(dx, dy) / STICK_REACH);
  stickKnob.style.transform = `translate(${dx / far}px, ${dy / far}px)`;
}

function bindTouch(input: InputState, skier: SkierState, game: GameActions): void {
  interface TouchRecord { role: 'move' | 'look'; startX: number; startY: number; lastX: number; lastY: number }
  const active = new Map<number, TouchRecord>();
  let lastRightTap = 0;
  const opts = { passive: false } as const;

  dom.canvas.addEventListener('touchstart', (e) => {
    if (!skier.started) return;
    e.preventDefault();
    for (const t of e.changedTouches) {
      // Leaning steers in gyro mode, so the whole screen looks around.
      const role = !input.tilt.enabled && t.clientX < window.innerWidth * 0.5 ? 'move' : 'look';
      active.set(t.identifier, { role, startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY });
      if (role === 'move') moveStick({ x: t.clientX, y: t.clientY });
      if (role === 'look') {
        input.lookHeld = true;
        const now = performance.now();
        if (now - lastRightTap < 280) centerHead(input);
        lastRightTap = now;
      }
    }
  }, opts);

  dom.canvas.addEventListener('touchmove', (e) => {
    if (!skier.started) return;
    e.preventDefault();
    for (const t of e.changedTouches) {
      const rec = active.get(t.identifier);
      if (!rec) continue;
      if (rec.role === 'move') {
        const dx = t.clientX - rec.startX;
        const dy = t.clientY - rec.startY;
        input.touchSteer = Math.abs(dx) < 6 ? 0 : clamp(-(dx - Math.sign(dx) * 6) / (STICK_REACH - 6), -1, 1);
        input.touchTuck = clamp((-dy - 14) / (STICK_REACH - 20), 0, 1);
        input.touchFloat = clamp((dy - 12) / 20, 0, 1);
        input.touchBrake = clamp((dy - 28) / (STICK_REACH - 32), 0, 1);
        moveStick({ x: rec.startX, y: rec.startY }, dx, dy);
      } else {
        input.lookDeltaX += (t.clientX - rec.lastX) * 1.65;
        input.lookDeltaY += (t.clientY - rec.lastY) * 1.65;
      }
      rec.lastX = t.clientX;
      rec.lastY = t.clientY;
    }
  }, opts);

  const end = (e: TouchEvent): void => {
    for (const t of e.changedTouches) {
      if (active.get(t.identifier)?.role === 'move') {
        input.releaseTouchStick();
        moveStick(null);
      }
      active.delete(t.identifier);
    }
    input.lookHeld = [...active.values()].some((rec) => rec.role === 'look');
  };
  dom.canvas.addEventListener('touchend', end, opts);
  dom.canvas.addEventListener('touchcancel', end, opts);

  const hold = (btn: HTMLElement, down: () => void, up: () => void): void => {
    const release = (e: Event): void => {
      e.preventDefault();
      e.stopPropagation();
      up();
      btn.classList.remove('active');
    };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      game.start();
      down();
      btn.classList.add('active');
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(type, release);
  };
  hold(dom.btnTouchPole, () => {
    input.touchPoleHeld = true;
    input.touchPolePulse = true;
  }, () => (input.touchPoleHeld = false));
  hold(dom.btnTouchPop, () => (input.touchPopHeld = true), () => {
    if (input.touchPopHeld) input.popReleased = true;
    input.touchPopHeld = false;
  });
  dom.btnTouchSwitch.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    game.start();
    game.toggleSwitch();
  });
}

function bindHudButtons(skier: SkierState, settings: Settings, game: GameActions): void {
  dom.zonePill.addEventListener('click', () => dom.topLeft.classList.toggle('open'));
  dom.btnLight.addEventListener('click', () => game.cycleLighting());
  dom.btnCam.addEventListener('click', () => game.cycleCamera());
  dom.btnReset.addEventListener('click', () => game.spawn(skier.zoneIndex));
  dom.btnSound.addEventListener('click', () => toggleMute(settings));
  dom.btnHelp.addEventListener('click', () => dom.controlsHint.classList.toggle('collapsed'));
  dom.btnSettings.addEventListener('click', () => dom.settingsPanel.classList.toggle('open'));
  dom.btnSettingsClose.addEventListener('click', () => dom.settingsPanel.classList.remove('open'));
}

function bindSettings(input: InputState, settings: Settings, game: GameActions): void {
  /** Write every control from `settings`, so the panel can never disagree with the game. */
  const sync = (): void => {
    const toggle = (el: HTMLElement, on: boolean, yes = 'ON', no = 'OFF'): void => {
      el.classList.toggle('on', on);
      el.textContent = on ? yes : no;
    };
    dom.setVolSlider.value = String(Math.round(settings.volume * 100));
    dom.setVolVal.textContent = `${dom.setVolSlider.value}%`;
    dom.setSensSlider.value = String(Math.round(settings.lookSens * 100));
    dom.setSensVal.textContent = `${settings.lookSens.toFixed(1)}×`;
    dom.setTiltSlider.value = String(Math.round(settings.tiltSens * 100));
    dom.setTiltVal.textContent = `${settings.tiltSens.toFixed(1)}×`;
    input.tilt.sensitivity = settings.tiltSens;
    toggle(dom.setInvertY, settings.invertY);
    toggle(dom.setMotionBlur, settings.motionBlur);
    toggle(dom.setSmoothCarve, settings.smoothCarve, 'SMOOTH', 'DIRECT');
    toggle(dom.setPhysx, settings.physx);
    toggle(dom.setAvalanches, settings.avalanches);
    toggle(dom.btnAvyToggle, settings.avalanches, 'AVY: ON', 'AVY: OFF');
    dom.btnAvyToggle.classList.toggle('off', !settings.avalanches);
  };
  const flip = (el: HTMLElement, key: 'invertY' | 'motionBlur' | 'smoothCarve' | 'avalanches' | 'physx'): void => {
    el.addEventListener('click', () => {
      settings[key] = !settings[key];
      sync();
    });
  };
  flip(dom.setInvertY, 'invertY');
  flip(dom.setMotionBlur, 'motionBlur');
  flip(dom.setSmoothCarve, 'smoothCarve');
  flip(dom.setPhysx, 'physx');
  flip(dom.setAvalanches, 'avalanches');
  flip(dom.btnAvyToggle, 'avalanches');
  dom.setVolSlider.addEventListener('input', () => {
    settings.volume = Number(dom.setVolSlider.value) / 100;
    sync();
  });
  dom.setSensSlider.addEventListener('input', () => {
    settings.lookSens = Number(dom.setSensSlider.value) / 100;
    sync();
  });
  dom.setTiltSlider.addEventListener('input', () => {
    settings.tiltSens = Number(dom.setTiltSlider.value) / 100;
    sync();
  });
  dom.qualGroup.addEventListener('click', (e) => {
    const q = (e.target as HTMLElement).closest<HTMLElement>('.seg-btn')?.dataset.q;
    if (isQualityId(q)) game.setQuality(q);
  });
  dom.btnSettingsReset.addEventListener('click', () => {
    Object.assign(settings, defaultSettings());
    sync();
    game.setQuality('auto');
    showToast('SETTINGS RESET');
  });
  sync();
}

const GYRO_NOTES: Record<Exclude<GyroResult, 'on'>, string> = {
  denied: '동작 센서가 허용되지 않아 자이로를 켤 수 없어요. 조이스틱으로 바로 탈 수 있어요.',
  unavailable: '이 창에서는 자이로를 쓸 수 없어요. 자이로는 폰의 Safari나 Chrome에서 열면 됩니다.',
  'tap-again': '허용됐어요. 자이로를 한 번 더 누르면 출발합니다.',
};

/** Phones steer with the on-screen stick or by leaning; the player picks one, here or later in the settings. */
function bindControlMode(input: InputState, game: GameActions): void {
  dom.ctlPick.hidden = dom.setCtlRow.hidden = !IS_MOBILE;
  if (!IS_MOBILE) return;
  const gyro = new Gyro(input.tilt);
  let mode: ControlMode = savedControl();
  let busy = false;
  const gyroSeg = dom.setCtlGroup.querySelector<HTMLButtonElement>('[data-ctl="gyro"]')!;
  const note = (msg: string): void => {
    dom.startGyroNote.textContent = msg;
    dom.startGyroNote.hidden = msg === '';
  };
  const sync = (): void => {
    const leaning = input.tilt.enabled;
    dom.setTiltRow.hidden = dom.btnTouchCenter.hidden = !leaning;
    dom.stick.hidden = leaning;
    dom.btnStartGyro.classList.toggle('active', mode === 'gyro');
    dom.btnStartStick.classList.toggle('active', mode === 'stick');
    for (const b of dom.setCtlGroup.querySelectorAll<HTMLElement>('.seg-btn')) b.classList.toggle('active', (b.dataset.ctl === 'gyro') === leaning);
  };
  /** Call straight from a tap: iOS only shows the motion prompt then. */
  const choose = async (wanted: ControlMode): Promise<GyroResult | 'stick' | null> => {
    if (busy) return null;
    if (wanted === 'stick') {
      gyro.disable();
      mode = 'stick';
      saveControl(mode);
      note('');
      sync();
      return 'stick';
    }
    busy = true;
    const result = await gyro.enable().finally(() => (busy = false));
    if (result === 'on') {
      input.releaseTouchStick();
      moveStick(null);
      mode = 'gyro';
      saveControl(mode);
      note('');
      showToast('GYRO ON · LEAN TO CARVE');
    } else {
      if (result !== 'tap-again') mode = 'stick';
      note(GYRO_NOTES[result]);
    }
    sync();
    return result;
  };
  const startWith = (wanted: ControlMode): void => {
    void choose(wanted).then((result) => {
      if (result === 'on' || result === 'stick') game.start();
    });
  };

  void gyro.probe((available) => {
    dom.btnStartGyro.toggleAttribute('disabled', !available);
    gyroSeg.disabled = !available;
    if (!available) {
      mode = 'stick';
      note(GYRO_NOTES.unavailable);
    } else if (gyro.resumed) {
      mode = 'gyro';
      note(GYRO_NOTES['tap-again']);
    }
    sync();
  });

  const pick = (el: HTMLElement, wanted: () => ControlMode): void =>
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      startWith(wanted());
    });
  pick(dom.btnStartStick, () => 'stick');
  pick(dom.btnStartGyro, () => 'gyro');
  pick(dom.startOverlay, () => mode);
  dom.setCtlGroup.addEventListener('click', (e) => {
    const wanted = (e.target as HTMLElement).closest<HTMLElement>('.seg-btn')?.dataset.ctl;
    if (wanted !== 'stick' && wanted !== 'gyro') return;
    void choose(wanted).then((result) => {
      if (result && result !== 'on' && result !== 'stick') showToast(GYRO_NOTES[result], 'sketchy');
    });
  });
  dom.btnTouchCenter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    input.tilt.recenter();
    showToast('GYRO CENTERED');
  });
  sync();
}

function bindGamepadStatus(): void {
  window.addEventListener('gamepadconnected', (e) => {
    dom.setGamepadStatus.textContent = `GAMEPAD: ${e.gamepad.id.slice(0, 26).toUpperCase()}`;
    dom.setGamepadStatus.classList.add('connected');
  });
  window.addEventListener('gamepaddisconnected', () => {
    dom.setGamepadStatus.textContent = 'GAMEPAD: NONE DETECTED';
    dom.setGamepadStatus.classList.remove('connected');
  });
}
