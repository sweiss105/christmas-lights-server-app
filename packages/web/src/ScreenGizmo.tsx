import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Line, TransformControls } from '@react-three/drei';
import * as THREE from 'three';
import { PackError, type ScreenConfig, type VideoFrames } from '@xmas/engine';
import { DEG, loopFrame, rgbToRgba, sizeFromScale, toMm, toTenth, type GizmoMode } from './screenGizmoMath';

const RAD = Math.PI / 180;
const OUTLINE = [[-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0], [-0.5, -0.5, 0]] as [number, number, number][];
const GRID: [number, number, number][][] = [-0.25, 0, 0.25].flatMap((c) => [
  [[c, -0.5, 0], [c, 0.5, 0]] as [number, number, number][],
  [[-0.5, c, 0], [0.5, c, 0]] as [number, number, number][],
]);

interface Props {
  screen: ScreenConfig;
  /** The video shown on the screen, if one is chosen and loaded. */
  frame: VideoFrames | undefined;
  /** Effect time (seconds): which frame of the looping clip shows. */
  t: () => number;
  /** Handles are shown (not while lights are being picked). */
  handles: boolean;
  mode: GizmoMode;
  /** Called while a handle is dragged. */
  onChange: (patch: Partial<ScreenConfig>) => void;
  /** Called when a drag ends. */
  onDone: () => void;
}

/** The selected screen in the 3D view: a translucent plane showing the video, with handles to move, turn and resize it. */
export function ScreenGizmo({ screen, frame, t, handles, mode, onChange, onDone }: Props) {
  const proxy = useRef<THREE.Group>(null);
  const [w, h] = screen.size;
  const rot = useMemo(() => screen.rotation.map((d) => d * RAD) as [number, number, number], [screen.rotation]);
  const startSize = useRef<[number, number]>([w, h]);
  const latest = useRef({ onChange, onDone, screen });
  latest.current = { onChange, onDone, screen };

  const tex = useVideoTexture(frame, t);

  const changed = () => {
    const o = proxy.current;
    if (!o) return;
    const { onChange: emit } = latest.current;
    if (mode === 'resize') {
      emit({ size: [sizeFromScale(startSize.current[0], o.scale.x), sizeFromScale(startSize.current[1], o.scale.y)] });
    } else if (mode === 'rotate') {
      emit({ rotation: [toTenth(o.rotation.x * DEG), toTenth(o.rotation.y * DEG), toTenth(o.rotation.z * DEG)] });
    } else {
      emit({ position: [toMm(o.position.x), toMm(o.position.y), toMm(o.position.z)] });
    }
  };

  return (
    <>
      <group position={screen.position} rotation={rot}>
        <group scale={[w, h, 1]}>
          <mesh>
            <planeGeometry args={[1, 1]} />
            <meshBasicMaterial key={tex ? 'video' : 'plain'} map={tex ?? null} color={tex ? '#ffffff' : '#7fb2ff'} transparent opacity={tex ? 0.45 : 0.12} side={THREE.DoubleSide} depthWrite={false} />
          </mesh>
          <Line points={OUTLINE} color="#9cc4ff" lineWidth={1.5} />
          {!tex && GRID.map((seg, i) => <Line key={i} points={seg} color="#9cc4ff" lineWidth={1} transparent opacity={0.35} />)}
        </group>
      </group>
      {screen.projection === 'projector' && screen.viewpoint && <ProjectorMarker from={screen.viewpoint} to={screen.position} />}
      {handles && (
        // The handles move an invisible stand-in, so a resize can scale it freely and the plane takes the size from `onChange`.
        <>
          <group ref={proxy} position={screen.position} rotation={rot} />
          <TransformControls
            object={proxy as React.RefObject<THREE.Object3D>}
            mode={mode === 'move' ? 'translate' : mode === 'rotate' ? 'rotate' : 'scale'}
            space={mode === 'move' ? 'world' : 'local'}
            size={0.8}
            showZ={mode !== 'resize'}
            translationSnap={null}
            onMouseDown={() => { startSize.current = [latest.current.screen.size[0], latest.current.screen.size[1]]; }}
            onObjectChange={changed}
            onMouseUp={() => { proxy.current?.scale.set(1, 1, 1); latest.current.onDone(); }}
          />
        </>
      )}
    </>
  );
}

/** Another screen: its outline only, faint, with no handles and no video. */
export function ScreenOutline({ screen }: { screen: ScreenConfig }) {
  const rot = useMemo(() => screen.rotation.map((d) => d * RAD) as [number, number, number], [screen.rotation]);
  return (
    <group position={screen.position} rotation={rot} scale={[screen.size[0], screen.size[1], 1]}>
      <Line points={OUTLINE} color="#9cc4ff" lineWidth={1} transparent opacity={0.15} />
    </group>
  );
}

/** A little camera at the projector's viewpoint, with a faint line to the middle of the screen. */
function ProjectorMarker({ from, to }: { from: [number, number, number]; to: [number, number, number] }) {
  const quat = useMemo(() => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize()), [from, to]);
  return (
    <>
      <group position={from} quaternion={quat}>
        <mesh position={[0, 0, 0.08]}><boxGeometry args={[0.14, 0.1, 0.16]} /><meshBasicMaterial color="#ffd27f" /></mesh>
        <mesh position={[0, 0, -0.08]} rotation-x={-Math.PI / 2}><coneGeometry args={[0.07, 0.12, 12]} /><meshBasicMaterial color="#ffd27f" /></mesh>
      </group>
      <Line points={[from, to]} color="#ffd27f" lineWidth={1} transparent opacity={0.3} />
    </>
  );
}

/**
 * A texture of the looping clip, redrawn only when the frame changes. A frame that fails to decode
 * leaves the previous one up. Disposed when the clip changes or the screen goes.
 */
function useVideoTexture(video: VideoFrames | undefined, t: () => number): THREE.DataTexture | null {
  const state = useMemo(() => {
    if (!video) return null;
    const { width, height } = video.header;
    const data = new Uint8Array(width * height * 4).fill(255);
    const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.flipY = true; // rows are stored top first; the plane's v runs bottom to top
    tex.needsUpdate = true;
    return { video, tex, data };
  }, [video]);
  const shown = useRef(-1);
  useEffect(() => { shown.current = -1; return () => state?.tex.dispose(); }, [state]);
  useFrame(() => {
    if (!state) return;
    const { header } = state.video;
    const i = loopFrame(t(), header.fps, header.frames);
    if (i === shown.current) return;
    shown.current = i;
    try {
      const rgb = state.video.frame(i);
      if (!rgb) return;
      rgbToRgba(rgb, state.data);
      state.tex.needsUpdate = true;
    } catch (e) {
      if (!(e instanceof PackError)) throw e;
    }
  });
  return state?.tex ?? null;
}
