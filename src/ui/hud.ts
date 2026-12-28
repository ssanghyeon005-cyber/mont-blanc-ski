import { ALPINE_PEAKS, DROP_ZONES } from '../config';
import { DEG2RAD, RAD2DEG, wrapAngle } from '../core/math';
import type { SkierState } from '../skier/state';
import { SURFACE_PHYSICS } from '../skier/surfaces';
import { dom } from './dom';

type Point = { x: number; z: number };

export class Hud {
  /** 0 = full HUD, 1 = raw recording overlay, 2 = nothing. */
  private mode = 0;
  private readonly pins: { el: HTMLElement; at: Point }[];

  constructor(private readonly skier: SkierState, peakAt: (index: number) => Point) {
    this.pins = ALPINE_PEAKS.map((pk, i) => {
      const el = document.createElement('div');
      el.className = 'peak-pin';
      el.innerHTML = `<div class="pk-tick"></div><div class="pk-name">${pk.name}</div><div class="pk-alt">${pk.altLabel}</div>`;
      dom.compassRibbon.appendChild(el);
      return { el, at: peakAt(i) };
    });
  }

  buildDropMenu(elevation: (index: number) => number, onSelect: (index: number) => void): void {
    dom.dropMenu.replaceChildren(
      ...DROP_ZONES.flatMap((zone, i) => {
        const btn = document.createElement('button');
        btn.className = 'drop-btn';
        const info = zone.plunge ? `▼${zone.plunge}m` : `${Math.round(elevation(i))}m`;
        btn.classList.toggle('plunge', !!zone.plunge);
        btn.innerHTML = `<span class="k">${(i + 1) % 10}</span><span>${zone.name.split(' — ')[0]}</span><span class="alt">${info}</span>`;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          onSelect(i);
          dom.topLeft.classList.remove('open');
        });
        if (!zone.plunge || DROP_ZONES[i - 1]?.plunge) return [btn];
        const title = document.createElement('div');
        title.className = 'drop-title';
        title.textContent = '절벽 · 급경사';
        return [title, btn];
      }),
    );
  }

  setZone(index: number): void {
    dom.zoneName.textContent = DROP_ZONES[index].name;
    dom.dropMenu.querySelectorAll('.drop-btn').forEach((btn, i) => btn.classList.toggle('active', i === index));
  }

  setSwitch(on: boolean): void {
    dom.switchChip.classList.toggle('show', on);
    dom.btnTouchSwitch.classList.toggle('active', on);
  }

  cycleMode(): void {
    this.mode = (this.mode + 1) % 3;
    dom.hud.classList.toggle('hidden', this.mode !== 0);
    dom.rawRecPill.classList.toggle('show', this.mode === 1);
  }

  setFps(fps: number): void {
    dom.fpsVal.textContent = String(fps);
    dom.fpsChip.classList.toggle('low', fps < 40);
  }

  update(elapsed: number, cameraFov: number): void {
    const s = this.skier;
    const speed = Math.round(s.speedKmh);
    const alt = Math.round(s.pos.y);
    if (this.mode === 1) {
      const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const ss = String(Math.floor(elapsed % 60)).padStart(2, '0');
      dom.rawRecTime.textContent = `REC ${mm}:${ss}`;
      dom.rawRecMeta.textContent = `4K · 60 · ${alt}m · ${speed} KM/H`;
    }
    if (this.mode !== 0) return;

    const edge = Math.round(Math.abs(s.edgeAngle) * RAD2DEG);
    dom.speedVal.textContent = String(speed).padStart(2, '0');
    dom.altVal.textContent = String(alt);
    dom.slopeVal.textContent = `${Math.round(s.slopeDeg)}°`;
    dom.dropVal.textContent = `${Math.max(0, Math.round(s.startAlt - s.pos.y))}m`;
    dom.edgeVal.textContent = edge < 4 ? 'FLAT' : `${s.edgeAngle > 0 ? 'L' : 'R'} ${edge}°`;
    dom.fallArrowGroup.style.transform = `rotate(${s.fallRelDeg.toFixed(1)}deg)`;

    if (dom.surfaceChip.dataset.surf !== s.surface) {
      dom.surfaceChip.dataset.surf = s.surface;
      dom.surfaceChip.textContent = SURFACE_PHYSICS[s.surface].label;
    }
    if (dom.stanceChip.dataset.mode !== s.stance) {
      dom.stanceChip.dataset.mode = s.stance;
      dom.stanceChip.textContent = s.stance;
    }

    dom.popBar.classList.toggle('show', s.popCharge > 0.02);
    if (s.popCharge > 0.02) dom.popFill.style.width = `${(s.popCharge * 100).toFixed(0)}%`;
    const inAir = !s.grounded && s.airTime > 0.14;
    dom.airBadge.classList.toggle('show', inAir);
    if (inAir) dom.airBadge.textContent = `AIR ${s.airTime.toFixed(1)}s`;

    // Buttons step back while moving, so the mountain fills the view.
    dom.hud.classList.toggle('riding', s.started && s.speedKmh > 12);

    const viewYaw = s.skiYaw + s.headYaw;
    const halfSpan = cameraFov * 0.65 * DEG2RAD;
    const shown: number[] = [];
    for (const { el, at } of this.pins) {
      const diff = wrapAngle(Math.atan2(s.pos.x - at.x, s.pos.z - at.z) - viewYaw);
      const px = (diff / halfSpan) * dom.compassRibbon.clientWidth * 0.5;
      // Peaks in nearly the same direction would print over each other: keep the first.
      const visible = Math.abs(diff) <= halfSpan && shown.every((o) => Math.abs(o - px) > 92);
      if (visible) shown.push(px);
      el.style.display = visible ? 'flex' : 'none';
      if (visible) el.style.left = `${(50 - (diff / halfSpan) * 50).toFixed(1)}%`;
    }
  }
}
