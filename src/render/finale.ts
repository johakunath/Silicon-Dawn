import * as THREE from 'three';
import { U } from './fx';

/** Dawn Engine finale: a light column into the sky plus an expanding flash wave (buildings layer reads `wave`). */
export class FinaleFX {
  group = new THREE.Group();
  private column: THREE.Mesh;
  private halo: THREE.Mesh;
  private uniforms = { uI: { value: 0 }, uT: { value: 0 }, uNoise: U.uNoise };
  private haloO = { value: 0 };
  wave = { x: 0, z: 0, r: -1 }; // r < 0 = inactive
  intensity = 0;

  constructor() {
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      vertexShader: `varying vec2 vUv; varying float vF; void main(){ vUv = uv; vF = abs((normalMatrix * normal).z); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform float uI; uniform float uT; uniform sampler2D uNoise; varying vec2 vUv; varying float vF;
        void main(){
          // bright core, soft edges, streaks that race upwards
          float core = pow(vF, 6.0), soft = vF * vF;
          float n = texture2D(uNoise, vec2(vUv.x * 2.0 + uT * 0.02, vUv.y * 1.6 - uT * 0.35)).r * 0.6 + texture2D(uNoise, vec2(vUv.x * 5.0 - uT * 0.03, vUv.y * 4.0 - uT * 0.9)).r * 0.4;
          float a = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.2) * uI * smoothstep(0.0, 0.012, vUv.y);
          vec3 c = mix(vec3(1.0, 0.72, 0.36), vec3(0.62, 0.8, 1.0), vUv.y) * (soft * smoothstep(0.35, 0.75, n) * 1.6) + vec3(1.0, 0.93, 0.8) * core * 1.6;
          gl_FragColor = vec4(c, a);
        }`,
    });
    const geo = new THREE.CylinderGeometry(2.4, 0.9, 90, 40, 1, true);
    geo.translate(0, 45, 0);
    this.column = new THREE.Mesh(geo, mat);
    this.column.renderOrder = 8;
    this.column.frustumCulled = false;
    const hgeo = new THREE.PlaneGeometry(9, 9).rotateX(-Math.PI / 2);
    this.halo = new THREE.Mesh(hgeo, new THREE.ShaderMaterial({
      uniforms: { uO: this.haloO }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform float uO; varying vec2 vUv; void main(){ float r = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(vec3(1.0, 0.8, 0.5) * 1.8, uO * smoothstep(1.0, 0.72, r) * smoothstep(0.3, 0.8, r)); }',
    }));
    this.group.add(this.column, this.halo);
    this.group.visible = false;
  }

  place(x: number, y: number, z: number) {
    this.group.position.set(x, y, z);
    this.wave.x = x; this.wave.z = z;
  }

  /** finale 0..1 time-normalised since ignition; charge = engine progress (pre-ignition glow) */
  update(now: number, dt: number, finale: number, charge: number) {
    this.uniforms.uT.value = now;
    const pre = charge > 0.6 ? (charge - 0.6) * 0.5 : 0;
    this.intensity = finale > 0 ? Math.min(1, finale * 6) * (0.85 + 0.15 * Math.sin(now * 3)) : pre * (0.6 + 0.4 * Math.sin(now * 6));
    this.group.visible = this.intensity > 0.01;
    this.uniforms.uI.value = this.intensity;
    const s = 1 + Math.sin(now * 2) * 0.05 + finale * 0.8;
    this.column.scale.set(s, 1, s);
    this.haloO.value = this.intensity * 0.35 * (1 - ((now * 0.6) % 1));
    this.halo.scale.setScalar(0.6 + ((now * 0.6) % 1) * 1.4);
    if (finale > 0) {
      // expanding flash wave across the base: radius grows to ~90 tiles over the first 30% of the finale
      this.wave.r = finale < 0.35 ? (finale / 0.35) * 90 : -1;
    } else this.wave.r = -1;
    void dt;
  }
}
