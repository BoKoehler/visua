// The Director "edits" the show to the song: scene changes on section boundaries (chosen by the
// section's character), flash-cuts on drops, camera cuts on 8-bar phrases, and nothing random off
// the grid. Deterministic per song (seeded), so the same track always gets the same edit.

import { rng, hashString } from './math.js';

const MOODS = {
  DROP: ['NEBULA', 'HALO', 'WARP'],
  PEAK: ['HALO', 'NEBULA', 'WARP', 'PRISM'],
  BUILD: ['WARP', 'NEBULA', 'PRISM'],
  VERSE: ['HORIZON', 'HALO', 'PRISM', 'LIQUID'],
  BREAK: ['LIQUID', 'HORIZON', 'PRISM'],
  INTRO: ['HORIZON', 'LIQUID', 'HALO'],
  OUTRO: ['LIQUID', 'HORIZON'],
  LIVE: ['HALO', 'NEBULA', 'HORIZON', 'LIQUID', 'WARP', 'PRISM'],
};

export class Director {
  constructor(renderer) {
    this.r = renderer;
    this.auto = true;
    this.cameraCuts = true;
    this.rand = rng(7);
    this.lastSwitch = -100;
    this.history = [];
    this.barsSinceSwitch = 0;
  }

  seed(str) { this.rand = rng(hashString(str || 'visua')); this.lastSwitch = -100; this.history = []; }

  pick(label) {
    const pool = MOODS[label] || MOODS.LIVE;
    const recent = new Set(this.history.slice(-2));
    const options = pool.filter((s) => s !== this.r.currentName && !recent.has(s));
    const list = options.length ? options : pool.filter((s) => s !== this.r.currentName);
    return list[Math.floor(this.rand() * list.length)] || pool[0];
  }

  go(name, transition, dur, t) {
    this.r.setScene(name, transition, dur);
    this.history.push(name);
    this.lastSwitch = t;
    this.barsSinceSwitch = 0;
  }

  // Called when a new song starts: open on a scene that matches the intro.
  start(f, label) {
    if (!this.auto) return;
    this.go(this.pick(label || 'INTRO'), 'dissolve', 1.6, f.t);
  }

  // After a jump in time, land on a scene that fits the section we jumped into.
  seeked(f) {
    if (!this.auto || !f.hasMap) return;
    const pool = MOODS[f.sectionLabel];
    if (pool && !pool.includes(this.r.currentName)) this.go(this.pick(f.sectionLabel), 'glitch', 0.45, f.t);
    else this.r.cut(false);
    // a seek is not an edit decision: let the next real boundary (e.g. a drop 2 s later) still cut
    this.lastSwitch = f.t - 5;
  }

  update(f) {
    if (!f.playing) return;
    const t = f.t;
    if (f.seekHit) { this.seeked(f); return; }
    if (f.downbeat) this.barsSinceSwitch++;
    if (f.dropHit) {
      if (this.auto && t - this.lastSwitch > 1.5) this.go(this.pick('DROP'), 'cut', 0, t);
      else this.r.cut(true);
      return;
    }
    if (this.auto && f.sectionHit && t - this.lastSwitch > 6 && f.hasMap) {
      const label = f.sectionLabel;
      if (label === 'DROP') return; // handled by dropHit at the exact impact
      const tr = label === 'BUILD' ? 'zoom' : label === 'BREAK' || label === 'OUTRO' ? 'dissolve' : this.rand() < 0.3 ? 'glitch' : 'fade';
      this.go(this.pick(label), tr, label === 'BREAK' ? 2.2 : 1.2, t);
      return;
    }
    if (this.auto && !f.hasMap && f.downbeat && this.barsSinceSwitch >= 16 && t - this.lastSwitch > 20) {
      const label = f.inDrop > 0.6 ? 'DROP' : f.tension > 0.4 ? 'BUILD' : 'LIVE';
      this.go(this.pick(label), f.inDrop > 0.6 ? 'cut' : 'fade', 1.0, t);
      if (f.inDrop > 0.6) this.r.flash(0.6);
      return;
    }
    if (this.cameraCuts && f.phraseHit && t - this.lastSwitch > 4) {
      const big = f.intensity > 0.6;
      this.r.cut(big);
      if (big) this.r.flash(0.35);
    } else if (this.cameraCuts && f.downbeat && f.inDrop > 0.7 && f.barIndex % 4 === 0 && t - this.lastSwitch > 4 && this.rand() < 0.5) {
      this.r.cut(false);
    }
  }
}
