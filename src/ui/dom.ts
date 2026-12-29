function byId<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} 요소를 찾을 수 없습니다`);
  return el as unknown as T;
}

const IDS = [
  'loader', 'loaderMsg', 'startOverlay', 'hud', 'rawRecPill', 'rawRecTime', 'rawRecMeta', 'compassRibbon', 'dropMenu', 'zoneName',
  'lightName', 'camName', 'btnLight', 'btnCam', 'btnReset', 'btnSound', 'btnHelp', 'btnSettings', 'btnSettingsClose', 'btnSettingsReset',
  'settingsPanel', 'controlsHint', 'lockHint', 'fpsVal', 'fpsChip', 'qualGroup', 'setQualLabel', 'setQualDetail', 'setVolVal', 'setSensVal',
  'setInvertY', 'setMotionBlur', 'setSmoothCarve', 'setAvalanches', 'setPhysx', 'setPhysxLabel', 'setGamepadStatus', 'btnAvyToggle', 'speedVal', 'altVal', 'slopeVal',
  'edgeVal', 'dropVal', 'surfaceChip', 'stanceChip', 'switchChip', 'popBar', 'popFill', 'airBadge', 'trickToast', 'btnTouchPole',
  'btnTouchSwitch', 'btnTouchPop', 'btnTouchCenter', 'btnStartGyro', 'startGyroNote', 'btnStartStick', 'ctlPick', 'setCtlRow', 'setCtlGroup', 'stick', 'stickKnob', 'setTiltRow', 'setTiltVal', 'demAttr',
] as const;

export const dom = {
  ...(Object.fromEntries(IDS.map((id) => [id, byId(id)])) as Record<(typeof IDS)[number], HTMLElement>),
  canvas: byId<HTMLCanvasElement>('viewport'),
  setVolSlider: byId<HTMLInputElement>('setVolSlider'),
  setSensSlider: byId<HTMLInputElement>('setSensSlider'),
  setTiltSlider: byId<HTMLInputElement>('setTiltSlider'),
  fallArrowGroup: byId<SVGGElement>('fallArrowGroup'),
  topLeft: document.querySelector<HTMLElement>('.top-left')!,
  zonePill: document.querySelector<HTMLElement>('.zone-pill')!,
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export type ToastQuality = 'info' | 'stomped' | 'sketchy' | 'wipeout';

export function showToast(msg: string, quality: ToastQuality = 'info'): void {
  dom.trickToast.textContent = msg;
  dom.trickToast.dataset.quality = quality;
  dom.trickToast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.trickToast.classList.remove('show'), 2100);
}
