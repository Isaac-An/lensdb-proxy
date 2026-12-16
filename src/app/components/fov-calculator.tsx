'use client';

/**
 * The field of view calculator, shared by both lens databases.
 *
 * It lived twice, once in product-details.tsx and once in its supplier twin,
 * as two copies of the same table and the same formula. That is why the same
 * two faults existed in both: a sensor list built from nominal format labels
 * rather than real active areas, and an f-tan-theta formula applied to lenses
 * that are nothing like rectilinear. Fixing one left the other wrong, which is
 * exactly what happened on 16 Dec.
 *
 * One copy now, imported by both.
 */
import React, { useState, useMemo } from 'react';
import type { Lens } from '@/app/lib/types';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const TEXT = 'rgba(76,76,76,1)';
const TEXT_MUTED = 'rgba(28,28,28,1)';
const inputStyle = { background: 'white', border: '1px solid #d1d5db', color: TEXT };

/*
 * Sensor geometry, taken from the sensor datasheets rather than the format label.
 *
 * The old list trusted the nominal optical format: a VD56G3 was entered as
 * 1/4" 3.2 x 2.4, diagonal 4.0. Its array is 1124 x 1364 at 2.61 um, so the
 * real active area is 2.9336 x 3.56 and the diagonal is 4.613. That is 13%
 * out, and portrait where the list said landscape. AR0145 was 12% out the
 * same way. The format label is marketing shorthand; pixel pitch times pixel
 * count is the truth.
 *
 * Generated from the RFQ agent's sensor table (src/sensors.ts), which is
 * built from the manufacturers' own datasheets. Regenerate rather than
 * hand-editing, so the two cannot drift apart.
 */
const SENSOR_PRESETS: Record<string, { w: number; h: number; d: number }> = {
  'AR0145 (1/4.3")': { w: 3.584, h: 2.24, d: 4.2264 },
  'AR0246 (1/4")': { w: 3.84, h: 2.16, d: 4.4058 },
  'AR0246 CSP CRA10 (1/4")': { w: 3.84, h: 2.16, d: 4.4058 },
  'AR0544 (1/4.2")': { w: 3.6288, h: 2.7216, d: 4.536 },
  'AR0830 (1/2.9")': { w: 5.376, h: 3.024, d: 6.1681 },
  'AR1335 (1/3.2")': { w: 4.6288, h: 3.432, d: 5.7623 },
  'AR2020 (1/1.8")': { w: 7.168, h: 5.376, d: 8.96 },
  'ARX383 (1/8")': { w: 1.792, h: 1.344, d: 2.24 },
  'IMX327 (1/2.8")': { w: 5.568, h: 3.132, d: 6.46 },
  'IMX335 (1/2.8")': { w: 5.184, h: 3.888, d: 6.52 },
  'IMX568 (1/1.8")': { w: 6.7514, h: 5.6334, d: 8.793 },
  'IMX577 (1/2.3")': { w: 6.2868, h: 4.712, d: 7.8566 },
  'IMX675 (1/2.8")': { w: 5.184, h: 3.888, d: 6.53 },
  'Mira016 WLO (1/11.6" or 1/10")': { w: 1.116, h: 1.116, d: 1.5783 },
  'Mira050 (1/7")': { w: 1.674, h: 2.232, d: 2.79 },
  'Mira220 (1/2.7")': { w: 4.464, h: 3.906, d: 5.9316 },
  'OV5675 (1/5")': { w: 2.903, h: 2.1773, d: 3.67 },
  'OV7251 (1/7.5")': { w: 1.92, h: 1.44, d: 2.47 },
  'OVM6211 (1/10.5")': { w: 1.2, h: 1.2, d: 1.6971 },
  'VD1940 (1/2.5")': { w: 5.76, h: 4.464, d: 7.2873 },
  'VD1943 Maneki (1/2.5")': { w: 5.76, h: 4.464, d: 7.2873 },
  'VD55G1 Wolfy (1/9")': { w: 1.7366, h: 1.5206, d: 2.3083 },
  'VD56G3 (1/4")': { w: 2.9336, h: 3.56, d: 4.613 },
  'VD5943 Maneki (1/2.5")': { w: 5.76, h: 4.464, d: 7.2873 },
  'VD65G4 (1/9")': { w: 1.7366, h: 1.5206, d: 2.3083 },
  'VD65G4CCC0/RW (1/9")': { w: 1.7366, h: 1.5206, d: 2.3083 },
  'VD66GY (1/4")': { w: 2.9336, h: 3.56, d: 4.613 },
};

const DEG = 180 / Math.PI;

/**
 * The f-tan-theta estimate. Only honest for a nearly undistorted lens.
 *
 * It was the whole calculator until 16 Dec, and it is wrong for most of what
 * we sell. Checked against the 2D25A's own datasheet at its own EFL on its
 * own sensor it gave 97.2 / 80.8 / 109.6 where the supplier states
 * 120 / 92 / 146.5: out by 19, 12 and 25 per cent, and always low, so a lens
 * looks narrower than it is and gets rejected when it would have worked.
 *
 * Kept only as a last resort, and the screen says when it is being used.
 */
function rectilinearFov(sensorDim: number, efl: number): number {
  return 2 * DEG * Math.atan(sensorDim / (2 * efl));
}

/** Half-dimensions of a sensor, which is what an angle is measured against. */
type Dims = { w: number; h: number; d: number };

/**
 * Pull sensor dimensions out of whatever the datasheet wrote in the field.
 *
 * Suppliers write it three ways: a name we already know, pixel counts and a
 * pitch ("600(H) x 800(V), 2.79um"), or millimetres outright. Pixel count
 * times pitch is the most trustworthy of the three, so it is tried first.
 */
function sensorDimsFrom(text: string | null | undefined): Dims | null {
  const t = String(text ?? '');
  if (!t.trim()) return null;

  const px = t.match(/(\d{3,5})\s*\(?H?\)?\s*[x\u00d7*]\s*(\d{3,5})\s*\(?V?\)?/i);
  const pitch = t.match(/(\d+(?:\.\d+)?)\s*(?:um|\u00b5m|\u03bcm)/i);
  if (px && pitch) {
    const w = Number(px[1]) * Number(pitch[1]) / 1000;
    const h = Number(px[2]) * Number(pitch[1]) / 1000;
    if (w > 0 && h > 0) return { w, h, d: Math.hypot(w, h) };
  }

  for (const [name, dims] of Object.entries(SENSOR_PRESETS)) {
    const bare = name.split(' (')[0];
    if (bare && new RegExp(`\\b${bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t)) return dims;
  }

  const mm = t.match(/(\d+(?:\.\d+)?)\s*[x\u00d7*]\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (mm) {
    const w = Number(mm[1]); const h = Number(mm[2]);
    if (w > 0 && h > 0 && w < 60 && h < 60) return { w, h, d: Math.hypot(w, h) };
  }
  return null;
}

const asNumber = (v: unknown): number | null => {
  const n = parseFloat(String(v ?? '').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/**
 * How this particular lens turns image height into angle, read off its own
 * datasheet rather than assumed.
 *
 * A real wide lens follows no textbook projection. The AE-LM5.5-9 sits
 * between rectilinear and stereographic: rectilinear under-reads all three of
 * its stated angles, stereographic over-reads all three. Assuming either is a
 * guess, and the engine's rule is that we do not guess at a lens.
 *
 * But the datasheet already tells us the answer at three field positions: the
 * horizontal, vertical and diagonal angles it makes on the sensor it was
 * designed for. Converted to (image height, angle) pairs and sorted by
 * height, those points describe the lens's actual mapping, and a fourth point
 * is known for free, since zero height is zero angle. Reading a new sensor's
 * angle off that curve uses the supplier's own measurements instead of a
 * model of a lens they did not build.
 *
 * Angles are paired with heights by SIZE, never by the H/V label. The
 * AE-LM5.5-9 is quoted as 107.7 horizontal and 86.5 vertical on an array that
 * is 600 wide and 800 tall, so the larger angle belongs to the longer side
 * and the labels are the other way round from the geometry.
 */
function mappingFromDatasheet(
  efl: number, own: Dims, fovH: number | null, fovV: number | null, fovD: number | null,
): { points: { y: number; deg: number }[] } | null {
  const sides = [own.w / 2, own.h / 2].sort((a, b) => a - b);
  const angles = [fovH, fovV].filter((a): a is number => a !== null && a > 0).sort((a, b) => a - b);
  const pts: { y: number; deg: number }[] = [{ y: 0, deg: 0 }];

  if (angles.length === 2) {
    pts.push({ y: sides[0], deg: angles[0] }, { y: sides[1], deg: angles[1] });
  }
  if (fovD && fovD > 0) pts.push({ y: own.d / 2, deg: fovD });

  if (pts.length < 2) return null;
  pts.sort((a, b) => a.y - b.y);
  // A mapping has to increase: more height, wider angle. If the datasheet
  // contradicts that, it is not usable and we say so rather than smoothing it.
  for (let i = 1; i < pts.length; i += 1) if (pts[i].deg < pts[i - 1].deg) return null;
  return { points: pts };
}

/**
 * Read an angle off the lens's own curve at a given image height.
 *
 * A monotone cubic through the measured points, rather than straight lines
 * between them. The difference is not cosmetic: a straight chord from the
 * axis to the first measured point under-reads the middle of the field,
 * because a lens rises faster near the centre and flattens towards the edge.
 *
 * The slope at the axis is not guessed either. Every lens is paraxial near
 * the centre, where the angle is 2*atan(y/f), so the slope at zero is 2/f.
 * Pinning it there took the error on a real cross-check from 2.2% to 0.6%.
 *
 * Monotonicity is enforced Fritsch-Carlson style, so the curve can never
 * turn back on itself and report a narrower angle further out, whatever the
 * datasheet's rounding does.
 */
function angleAt(
  y: number, pts: { y: number; deg: number }[], efl: number,
): { deg: number; extrapolated: boolean } {
  const n = pts.length;
  if (n < 2) return { deg: 0, extrapolated: true };
  const xs = pts.map((p) => p.y);
  const ys = pts.map((p) => p.deg);
  const h: number[] = []; const slope: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    h.push(xs[i + 1] - xs[i]);
    slope.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1));
  }

  const m: number[] = new Array(n);
  // The paraxial slope at the axis, in degrees per mm of image height.
  m[0] = (2 * DEG) / efl;
  if (slope[0] <= 0) m[0] = 0;
  else if (m[0] / slope[0] > 3) m[0] = 3 * slope[0];
  for (let i = 1; i < n - 1; i += 1) {
    if (slope[i - 1] * slope[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
    }
  }
  m[n - 1] = slope[n - 2];

  if (y <= xs[n - 1]) {
    for (let i = 0; i < n - 1; i += 1) {
      if (y <= xs[i + 1]) {
        const t = (y - xs[i]) / h[i];
        const t2 = t * t; const t3 = t2 * t;
        const deg = (2 * t3 - 3 * t2 + 1) * ys[i]
          + (t3 - 2 * t2 + t) * h[i] * m[i]
          + (-2 * t3 + 3 * t2) * ys[i + 1]
          + (t3 - t2) * h[i] * m[i + 1];
        return { deg, extrapolated: false };
      }
    }
  }
  /*
   * Past the last measured point the datasheet says nothing, so the outer
   * slope is carried on. That is a guess and is marked as one: a lens
   * flattens towards the edge of its image circle, so this reads high.
   */
  return { deg: ys[n - 1] + (y - xs[n - 1]) * m[n - 1], extrapolated: true };
}


export function FovCalculator({ lens }: { lens: Lens }) {
  const lensEfl = lens.efl;
  const [sensorPreset, setSensorPreset] = useState('');
  const [customW, setCustomW] = useState('');
  const [customH, setCustomH] = useState('');
  const [eflOverride, setEflOverride] = useState('');

  const eflNum = useMemo(() => {
    if (eflOverride) return parseFloat(eflOverride);
    return parseFloat(String(lensEfl ?? ''));
  }, [eflOverride, lensEfl]);

  const dims = useMemo(() => {
    if (sensorPreset && sensorPreset !== 'custom' && SENSOR_PRESETS[sensorPreset]) return SENSOR_PRESETS[sensorPreset];
    const w = parseFloat(customW);
    const h = parseFloat(customH);
    if (!isNaN(w) && !isNaN(h) && w > 0 && h > 0) return { w, h, d: Math.sqrt(w * w + h * h) };
    return null;
  }, [sensorPreset, customW, customH]);

  /*
   * Can this lens cover the chosen sensor at all?
   *
   * This is checked before any angle is worked out, because it decides
   * whether the question is worth answering. The AE-LM5.5-9 has a 3.4 mm
   * image circle: it covers the Mira050 it was made for (2.79 mm diagonal)
   * and cannot cover a VD56G3 (4.613 mm), which it misses by 26%. The old
   * calculator answered 120.5 / 105.3 / 130.8 for that pairing without a
   * word, and those corners would simply be black.
   */
  const coverage = useMemo(() => {
    const circle = asNumber(lens.maxImageCircle);
    if (!dims || !circle || circle <= 0) return null;
    return { circle, needs: dims.d, covers: circle >= dims.d - 1e-6 };
  }, [dims, lens.maxImageCircle]);

  /* The lens's own mapping, from the sensor its datasheet was written for. */
  const mapping = useMemo(() => {
    const own = sensorDimsFrom(lens.sensorSize);
    if (!own || isNaN(eflNum) || eflNum <= 0) return null;
    return mappingFromDatasheet(
      eflNum, own, asNumber(lens.fovH), asNumber(lens.fovV), asNumber(lens.fovD),
    );
  }, [lens.sensorSize, lens.fovH, lens.fovV, lens.fovD, eflNum]);

  const results = useMemo(() => {
    if (!dims || isNaN(eflNum) || eflNum <= 0) return null;
    if (coverage && !coverage.covers) return null;

    if (mapping) {
      const h = angleAt(dims.w / 2, mapping.points, eflNum);
      const v = angleAt(dims.h / 2, mapping.points, eflNum);
      const d = angleAt(dims.d / 2, mapping.points, eflNum);
      return {
        horizontal: h.deg, vertical: v.deg, diagonal: d.deg,
        method: "from this lens's own measured angles" as const,
        extrapolated: h.extrapolated || v.extrapolated || d.extrapolated,
      };
    }
    return {
      horizontal: rectilinearFov(dims.w, eflNum),
      vertical: rectilinearFov(dims.h, eflNum),
      diagonal: rectilinearFov(dims.d, eflNum),
      method: 'rectilinear estimate' as const,
      extrapolated: false,
    };
  }, [dims, eflNum, mapping, coverage]);

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold uppercase tracking-wide" style={{ color: TEXT }}>Sensor</Label>
        <Select value={sensorPreset} onValueChange={v => { setSensorPreset(v); setCustomW(''); setCustomH(''); }}>
          <SelectTrigger className="h-8 text-xs" style={inputStyle}><SelectValue placeholder="Select sensor..." /></SelectTrigger>
          <SelectContent>
            <SelectItem value="custom">Custom</SelectItem>
            {Object.keys(SENSOR_PRESETS).map(k => <SelectItem key={k} value={k} className="text-xs">{k}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {(!sensorPreset || sensorPreset === 'custom') && (
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold uppercase tracking-wide" style={{ color: TEXT }}>Custom size (mm)</Label>
          <div className="flex gap-2">
            <Input type="number" placeholder="Width" value={customW} onChange={e => setCustomW(e.target.value)} className="h-8 text-xs" style={inputStyle} />
            <Input type="number" placeholder="Height" value={customH} onChange={e => setCustomH(e.target.value)} className="h-8 text-xs" style={inputStyle} />
          </div>
        </div>
      )}
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold uppercase tracking-wide" style={{ color: TEXT }}>EFL (mm)</Label>
        <Input type="number" placeholder={lensEfl ? `${lensEfl} (from lens)` : 'Enter EFL...'} value={eflOverride} onChange={e => setEflOverride(e.target.value)} className="h-8 text-xs" style={inputStyle} />
        {!eflOverride && lensEfl && <p className="text-xs" style={{ color: TEXT }}>Using lens EFL: {lensEfl}mm</p>}
      </div>
      {coverage && !coverage.covers && (
        <div className="rounded-xl p-3 text-xs space-y-1" style={{ background: 'rgba(200,50,50,0.08)', border: '1px solid rgba(200,50,50,0.30)', color: 'rgb(150,40,40)' }}>
          <p className="font-semibold">This lens cannot cover that sensor.</p>
          <p>
            Its image circle is {coverage.circle} mm and the sensor needs {coverage.needs.toFixed(3)} mm,
            so it is short by {(coverage.needs - coverage.circle).toFixed(3)} mm
            ({((coverage.needs - coverage.circle) / coverage.needs * 100).toFixed(0)}% of the diagonal).
            The corners would be dark. No field of view is shown, because there is no usable image out there to measure.
          </p>
        </div>
      )}
      {results ? (
        <div className="rounded-xl p-3 space-y-2" style={{ background: 'rgba(249,250,251,1)', border: '1px solid #e5e7eb' }}>
          {[['Horizontal', results.horizontal], ['Vertical', results.vertical], ['Diagonal', results.diagonal]].map(([label, val]) => (
            <div key={label as string} className="flex justify-between text-xs">
              <span style={{ color: TEXT_MUTED }}>{label}</span>
              <span className="font-semibold" style={{ color: TEXT }}>{(val as number).toFixed(1)}°</span>
            </div>
          ))}
          {/*
            How the figure was reached belongs beside it. A number from the
            lens's own measurements and a number from a formula that assumes
            no distortion look identical on screen, and only one of them is
            worth quoting to a customer.
          */}
          <div className="pt-1 text-xs" style={{ color: TEXT_MUTED, borderTop: '1px solid #e5e7eb' }}>
            {results.method === 'rectilinear estimate' ? (
              <span style={{ color: 'rgb(150,100,10)' }}>
                Rectilinear estimate. This lens does not state its own field of view and sensor,
                so there is nothing to read its real behaviour from. Only trust this for a lens with
                little distortion: on a wide lens it reads low, by 20% or more. Ask the supplier.
              </span>
            ) : (
              <span>
                Worked out from this lens&rsquo;s own stated angles on its {lens.sensorSize},
                not from a formula.
                {results.extrapolated && ' Part of this is beyond the field the datasheet measures, so it reads high. Confirm with the supplier.'}
              </span>
            )}
          </div>
        </div>
      ) : (
        !coverage || coverage.covers ? (
          <p className="text-xs" style={{ color: TEXT_MUTED }}>{!dims ? 'Select a sensor to calculate FOV.' : 'Enter a valid EFL to calculate.'}</p>
        ) : null
      )}
    </div>
  );
}

const formatValue = (value: string | number | undefined | null, unit: string = '') => {
  if (value === null || value === undefined || String(value).trim() === '') return '—';
  return `${value}${unit}`;
};

type Note = { id: string; text: string; timestamp: number };

