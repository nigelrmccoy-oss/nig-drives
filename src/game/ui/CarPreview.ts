import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createVehicle } from '../vehicles/VehicleFactory';
import { VEHICLE_SPECS, type VehicleId } from '../vehicles/Vehicle';

export class CarPreview {
  private renderer: THREE.WebGLRenderer | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 200);
  private car: THREE.Object3D | null = null;
  private raf = 0;

  show(canvas: HTMLCanvasElement, id: VehicleId): void {
    if (canvas !== this.canvas) {
      this.dispose();
    }
    this.canvas = canvas;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(canvas.clientWidth || 480, canvas.clientHeight || 200, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.35));
    const light = new THREE.DirectionalLight(0xffffff, 1.6);
    light.position.set(4, 6, 5);
    this.scene.add(light);
    this.renderer = renderer;
    this.camera.aspect = canvas.clientWidth / canvas.clientHeight;
    this.camera.updateProjectionMatrix();

    if (this.car) {
      this.scene.remove(this.car);
    }
    const spec = VEHICLE_SPECS[id];
    this.car = createVehicle(id).mesh;
    this.scene.add(this.car);
    this.camera.position.set(spec.length * 0.95, spec.height * 1.1 + 0.6, spec.length * 1.15);
    this.camera.lookAt(0, spec.height * 0.45, 0);

    if (this.raf === 0) {
      const tick = (): void => {
        if (!this.canvas || !this.canvas.isConnected) {
          this.dispose();
          return;
        }
        if (this.car) {
          this.car.rotation.y += 0.006;
        }
        this.renderer?.render(this.scene, this.camera);
        this.raf = requestAnimationFrame(tick);
      };
      this.raf = requestAnimationFrame(tick);
    }
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.car) {
      this.scene.remove(this.car);
      this.car = null;
    }
    this.scene.environment?.dispose();
    this.scene.environment = null;
    this.scene.clear();
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer = null;
    }
    this.canvas = null;
  }
}
