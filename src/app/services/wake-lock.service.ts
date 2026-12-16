import { Injectable } from '@angular/core';

/**
 * Mantiene la pantalla encendida (evita bloqueo automático) mientras está activo.
 * - Usa Screen Wake Lock API nativa (Android Chrome, Edge, iOS Safari 16.4+).
 * - Re-adquiere automáticamente el bloqueo si la pestaña pierde y recupera visibilidad.
 * - Incluye respaldo con video silencioso inline (playsinline muted loop) para navegadores
 *   móviles antiguos sin soporte de navigator.wakeLock.
 */
@Injectable({
  providedIn: 'root'
})
export class WakeLockService {
  private wakeLockSentinel: any = null;
  private isEnabled = false;
  private fallbackVideo: HTMLVideoElement | null = null;
  private visibilityListenerBound = false;

  // MP4 mínimo válido de 1x1 píxel (silencioso) para respaldo en iOS antiguo
  private readonly silentVideoBase64 =
    'data:video/mp4;base64,' +
    'AAAAHGZ0eXBtcDQyAAAAAG1wNDJpc29tYXZjMQAAAS9tb292AAAAbG12aGQAAAAA0gAA' +
    'ANJAAAOgAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAA' +
    'AAAAAAAAAAAAAAAAAAAAAAAAAAEAAAC3dHJhawAAAFx0a2hkAAAADwAAAADSAQAAAAAA' +
    'AAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAA' +
    'AAIAAAACAAAAU21kaWEAAAAgbWRoZAAAAADSAAAA0kAAA+gAAAGgVxAAAAAALWhkbHIA' +
    'AAAAAAAAdmlkZQAAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAAADW1pbmYAAAAUdm1o' +
    'ZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAA' +
    'ABxzdGJsAAAAFHN0c2QAAAAAAAAAAQAAABxzdHRzAAAAAAAAAAAAAA==';

  private onVisibilityChange = () => {
    if (this.isEnabled && document.visibilityState === 'visible') {
      this.acquireNativeWakeLock();
    }
  };

  async enable(): Promise<boolean> {
    this.isEnabled = true;
    this.bindVisibilityListener();

    const nativeOk = await this.acquireNativeWakeLock();
    if (nativeOk) {
      return true;
    }

    // Respaldo para navegadores sin Wake Lock API (ej. iOS Safari < 16.4)
    return this.startFallbackVideo();
  }

  async disable(): Promise<void> {
    this.isEnabled = false;
    this.unbindVisibilityListener();
    await this.releaseNativeWakeLock();
    this.stopFallbackVideo();
  }

  get active(): boolean {
    return this.isEnabled && (!!this.wakeLockSentinel || !!this.fallbackVideo);
  }

  private bindVisibilityListener() {
    if (this.visibilityListenerBound) return;
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.visibilityListenerBound = true;
  }

  private unbindVisibilityListener() {
    if (!this.visibilityListenerBound) return;
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.visibilityListenerBound = false;
  }

  private async acquireNativeWakeLock(): Promise<boolean> {
    try {
      const nav: any = navigator;
      if (!nav?.wakeLock?.request) {
        return false;
      }

      if (this.wakeLockSentinel) {
        return true;
      }

      const sentinel = await nav.wakeLock.request('screen');
      this.wakeLockSentinel = sentinel;

      sentinel.addEventListener('release', () => {
        this.wakeLockSentinel = null;
      });

      return true;
    } catch {
      this.wakeLockSentinel = null;
      return false;
    }
  }

  private async releaseNativeWakeLock(): Promise<void> {
    try {
      if (this.wakeLockSentinel) {
        await this.wakeLockSentinel.release();
      }
    } catch {
      // Ignorar si ya fue liberado por el sistema
    } finally {
      this.wakeLockSentinel = null;
    }
  }

  private startFallbackVideo(): boolean {
    try {
      if (this.fallbackVideo) {
        this.fallbackVideo.play().catch(() => {});
        return true;
      }

      const video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.setAttribute('muted', '');
      video.setAttribute('loop', '');
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.src = this.silentVideoBase64;
      video.style.position = 'fixed';
      video.style.width = '1px';
      video.style.height = '1px';
      video.style.opacity = '0.001';
      video.style.pointerEvents = 'none';
      video.style.top = '0';
      video.style.left = '0';
      video.style.zIndex = '-1';

      document.body.appendChild(video);
      this.fallbackVideo = video;
      video.play().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  private stopFallbackVideo() {
    try {
      if (this.fallbackVideo) {
        this.fallbackVideo.pause();
        this.fallbackVideo.removeAttribute('src');
        this.fallbackVideo.load();
        if (this.fallbackVideo.parentNode) {
          this.fallbackVideo.parentNode.removeChild(this.fallbackVideo);
        }
      }
    } catch {
      // Ignorar errores de limpieza
    } finally {
      this.fallbackVideo = null;
    }
  }
}
