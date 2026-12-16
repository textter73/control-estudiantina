import { Component, OnInit, OnDestroy, HostListener, ViewChild, ElementRef } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AngularFirestore } from '@angular/fire/compat/firestore';
import { AngularFireAuth } from '@angular/fire/compat/auth';
import { SongbookService } from '../../services/songbook.service';
import { WakeLockService } from '../../services/wake-lock.service';
import {
  EventPlaylist,
  EventPlaylistService,
  PlaylistLiveCue,
  PlaylistSongItem
} from '../../services/event-playlist.service';
import Swal from 'sweetalert2';

export interface ParsedLyricLine {
  text: string;
  kind: 'section' | 'chords' | 'repeat' | 'lyric' | 'blank';
}

interface OfflinePlaylistBundle {
  savedAt: string;
  playlist: EventPlaylist;
  songsMap: { [songId: string]: any };
}

@Component({
  selector: 'app-event-playlists',
  templateUrl: './event-playlists.component.html',
  styleUrls: ['./event-playlists.component.css']
})
export class EventPlaylistsComponent implements OnInit, OnDestroy {
  @ViewChild('lyricsScrollContainer') lyricsScrollContainer?: ElementRef<HTMLDivElement>;

  private readonly NIGHT_MODE_KEY = 'estudiantina_lyrics_night_mode';
  private readonly FONT_SIZE_KEY = 'estudiantina_lyrics_font_size';
  private readonly OFFLINE_CACHE_KEY = 'estudiantina_offline_playlists_v1';

  user: any = null;
  userProfile: any = null;
  isAdmin = false;
  isOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;
  isOfflineOnlyView = false;

  // Datos principales
  playlists: EventPlaylist[] = [];
  events: any[] = [];
  allSongs: any[] = [];
  offlineSongsMap: { [songId: string]: any } = {};
  offlineCache: { [playlistId: string]: OfflinePlaylistBundle } = {};
  songCategories: string[] = [];
  loadingPlaylists = true;
  loadingSongs = true;

  // Vista activa: listado de playlists o detalle de una playlist
  selectedPlaylist: EventPlaylist | null = null;
  isSaving = false;

  // Filtros del listado
  searchTerm = '';
  filterMode: 'all' | 'with-event' | 'general' | 'offline' = 'all';

  // Modal de crear / editar metadata de playlist
  showPlaylistFormModal = false;
  editingPlaylistId: string | null = null;
  playlistForm = {
    name: '',
    description: '',
    eventId: '',
    eventDate: ''
  };

  // Modal selector de canciones del cancionero
  showSongPickerModal = false;
  pickerSearchTerm = '';
  pickerCategoryFilter = 'all';

  // Drag & Drop para ordenar canciones y separadores
  draggedSongIndex: number | null = null;
  dragOverSongIndex: number | null = null;
  dragDropPosition: 'before' | 'after' = 'before';

  // Visor de letra (Modo Atril / Presentación)
  viewingSongIndex: number | null = null;
  isLyricsFullscreen = false;
  isNightMode = false;
  lyricsFontSize = 18;
  readonly minLyricsFontSize = 10;
  readonly maxLyricsFontSize = 44;

  // Auto-scroll (Teleprompter)
  isAutoScrolling = false;
  autoScrollSpeed: 'super-slow' | 'slow' | 'medium' | 'fast' = 'super-slow';
  private readonly speedPxPerSec: { [key in 'super-slow' | 'slow' | 'medium' | 'fast']: number } = {
    'super-slow': 10,
    slow: 18,
    medium: 32,
    fast: 52
  };
  private autoScrollRafId: number | null = null;
  private lastScrollFrameTime = 0;
  private scrollSubpixelAcc = 0;

  // Swipe y HUD discreto en pantalla completa
  showFullscreenHud = false;
  swipeBannerText = '';
  private hudHideTimer: any = null;
  private swipeBannerTimer: any = null;
  private touchStartX = 0;
  private touchStartY = 0;
  private touchStartTime = 0;

  // Modo "Seguir al Director" en tiempo real (espejo completo)
  isLeadingLive = false;
  isFollowingDirector = false;
  showQuickCuePanel = false;
  activeLiveCue: PlaylistLiveCue | null = null;
  activeLiveLineIndex: number | null = null;
  private lastSeenCueId: string | null = null;
  private liveCueTimer: any = null;
  private lastSyncedLiveIndex: number | null = null;
  private lastSyncedLineIndex: number | null = null;
  private lastBroadcastScrollRatio = -1;
  private lastScrollBroadcastTime = 0;
  private scrollBroadcastTimer: any = null;
  private isApplyingRemoteScroll = false;

  readonly quickCuePresets: { label: string; text: string; tone: 'info' | 'warning' | 'danger' | 'accent' }[] = [
    { label: '🎸 Instrumentación', text: '🎸 INSTRUMENTACIÓN', tone: 'accent' },
    { label: '🔁 Repetir Coro', text: '🔁 REPETIR CORO', tone: 'warning' },
    { label: '🔁 Se repite todo', text: '🔁 SE REPITE TODO', tone: 'warning' },
    { label: '🏁 Final', text: '🏁 FINAL', tone: 'danger' },
    { label: '✋ Corte / Alto', text: '✋ CORTE / ALTO', tone: 'danger' },
    { label: '🤫 Más suave', text: '🤫 MÁS SUAVE', tone: 'info' },
    { label: '🔊 Más fuerte', text: '🔊 MÁS FUERTE', tone: 'accent' },
    { label: '🐢 Más lento', text: '🐢 MÁS LENTO', tone: 'info' },
    { label: '⚡ Más rápido', text: '⚡ MÁS RÁPIDO', tone: 'info' }
  ];

  // Cache de parseo de letra para resaltado de acordes y secciones
  private cachedLyricsSource: string | null = null;
  private cachedParsedLines: ParsedLyricLine[] = [];

  private pendingEventIdParam: string | null = null;
  private handledRouteParam = false;

  private readonly onOnlineBound = () => {
    this.isOffline = false;
  };
  private readonly onOfflineBound = () => {
    this.isOffline = true;
    this.hydrateFromOfflineCache();
  };

  readonly sectionPresets = [
    '⛪ Entrada',
    '⛪ Ofertorio',
    '⛪ Comunión',
    '⛪ Salida',
    '🎭 1er Set',
    '☕ Descanso',
    '🎭 2do Set',
    '🎉 Cierre / Encore'
  ];

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private afAuth: AngularFireAuth,
    private firestore: AngularFirestore,
    private songbookService: SongbookService,
    private playlistService: EventPlaylistService,
    private wakeLockService: WakeLockService
  ) {}

  ngOnInit() {
    this.pendingEventIdParam = this.route.snapshot.queryParams['eventId'] || null;
    this.isOfflineOnlyView = this.route.snapshot.queryParams['offlineOnly'] === 'true';
    this.isNightMode = localStorage.getItem(this.NIGHT_MODE_KEY) === 'true';
    const savedSize = Number(localStorage.getItem(this.FONT_SIZE_KEY));
    if (!isNaN(savedSize) && savedSize >= this.minLyricsFontSize && savedSize <= this.maxLyricsFontSize) {
      this.lyricsFontSize = savedSize;
    }
    this.loadOfflineCacheFromStorage();

    window.addEventListener('online', this.onOnlineBound);
    window.addEventListener('offline', this.onOfflineBound);

    if (this.isOffline || this.isOfflineOnlyView) {
      this.hydrateFromOfflineCache(true);
      if (this.isOfflineOnlyView) {
        this.filterMode = 'offline';
      }
    }

    this.afAuth.authState.subscribe(async (user) => {
      if (!user) {
        if (this.isOffline || this.isOfflineOnlyView) {
          this.hydrateFromOfflineCache(true);
          return;
        }
        this.router.navigate(['/']);
        return;
      }
      this.user = user;
      if (this.isOfflineOnlyView) {
        return;
      }
      try {
        const userDoc = await this.firestore.collection('users').doc(user.uid).get().toPromise();
        this.userProfile = userDoc?.data();
        this.isAdmin = !!this.userProfile?.profiles?.includes('administrador');
      } catch {
        // Si no hay conexión, seguir en modo lectura offline
      }

      this.loadPlaylists();
      this.loadEvents();
      this.loadSongs();
    });
  }

  ngOnDestroy() {
    this.stopAutoScroll();
    this.clearTimers();
    this.wakeLockService.disable();
    window.removeEventListener('online', this.onOnlineBound);
    window.removeEventListener('offline', this.onOfflineBound);
    this.lockDocumentScroll(false);
  }

  goBack() {
    const returnUrl = this.route.snapshot.queryParams['returnUrl'];
    if (returnUrl) {
      this.router.navigate([returnUrl]);
    } else if (!this.user) {
      this.router.navigate(['/']);
    } else {
      this.router.navigate(['/dashboard']);
    }
  }

  private normalizePlaylistSongs(rawSongs: any[]): PlaylistSongItem[] {
    return [...(rawSongs || [])]
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map((s, idx) => ({
        itemType: s.itemType === 'section' ? 'section' : 'song',
        sectionId: s.sectionId || '',
        songId: s.songId || '',
        order: idx + 1,
        title: s.title || '',
        category: s.category || '',
        note: s.note || '',
        musicalKey: s.musicalKey || '',
        capo: s.capo || '',
        lead: s.lead || ''
      }));
  }

  loadPlaylists() {
    this.loadingPlaylists = true;
    this.playlistService.getPlaylists().subscribe(
      (items: EventPlaylist[]) => {
        const normalized = (items || [])
          .map(pl => ({
            ...pl,
            songs: this.normalizePlaylistSongs(pl.songs || [])
          }))
          .sort((a, b) => {
            const dateA = a.eventDate || '';
            const dateB = b.eventDate || '';
            if (dateA && dateB && dateA !== dateB) return dateB.localeCompare(dateA);
            const updA = a.updatedAt?.toDate ? a.updatedAt.toDate().getTime() : 0;
            const updB = b.updatedAt?.toDate ? b.updatedAt.toDate().getTime() : 0;
            return updB - updA;
          });

        this.playlists = normalized;

        if (this.selectedPlaylist?.id) {
          const refreshed = this.playlists.find(p => p.id === this.selectedPlaylist!.id);
          this.selectedPlaylist = refreshed || null;

          if (refreshed) {
            this.handleLiveSessionUpdate(refreshed);
          }
        }

        this.loadingPlaylists = false;
        this.tryHandleEventIdParam();
      },
      () => {
        // Fallback offline si Firestore falla
        this.hydrateFromOfflineCache();
      }
    );
  }

  loadEvents() {
    this.firestore
      .collection('events', ref => ref.orderBy('date', 'desc'))
      .valueChanges({ idField: 'id' })
      .subscribe(
        (events: any[]) => {
          this.events = events || [];
          this.tryHandleEventIdParam();
        },
        () => {}
      );
  }

  loadSongs() {
    this.loadingSongs = true;
    this.songbookService.getSongs().subscribe(
      (res: any) => {
        this.allSongs = res.map((doc: any) => ({ id: doc.payload.doc.id, ...doc.payload.doc.data() }));
        const uniqueCats = [...new Set(this.allSongs.map(s => s.category).filter(Boolean))];
        this.songCategories = uniqueCats.sort((a, b) => a.localeCompare(b));
        this.loadingSongs = false;
      },
      () => {
        this.loadingSongs = false;
      }
    );
  }

  private tryHandleEventIdParam() {
    if (this.handledRouteParam || !this.pendingEventIdParam || this.loadingPlaylists) return;

    const matching = this.playlists.find(p => p.eventId === this.pendingEventIdParam);
    if (matching) {
      this.handledRouteParam = true;
      this.selectPlaylist(matching);
      return;
    }

    if (this.events.length > 0) {
      this.handledRouteParam = true;
      if (this.isAdmin) {
        this.openCreatePlaylistModal(this.pendingEventIdParam);
      }
    }
  }

  // =========================================================
  // HELPERS DE CANCIONES Y SEPARADORES
  // =========================================================

  isSection(item?: PlaylistSongItem | null): boolean {
    return item?.itemType === 'section';
  }

  getPlaylistSongCount(playlist?: EventPlaylist | null): number {
    if (!playlist?.songs) return 0;
    return playlist.songs.filter(s => !this.isSection(s)).length;
  }

  getPreviewSongs(playlist: EventPlaylist): PlaylistSongItem[] {
    return (playlist.songs || []).filter(s => !this.isSection(s)).slice(0, 4);
  }

  getDisplaySongNumber(index: number): number {
    let count = 0;
    for (let i = 0; i <= index && i < this.currentItems.length; i++) {
      if (!this.isSection(this.currentItems[i])) {
        count++;
      }
    }
    return count;
  }

  getPlayableSongIndices(): number[] {
    const indices: number[] = [];
    this.currentItems.forEach((item, idx) => {
      if (!this.isSection(item)) indices.push(idx);
    });
    return indices;
  }

  getCurrentPlayablePosition(): number {
    if (this.viewingSongIndex === null) return 0;
    const playable = this.getPlayableSongIndices();
    const pos = playable.indexOf(this.viewingSongIndex);
    return pos >= 0 ? pos + 1 : 0;
  }

  getTotalPlayableCount(): number {
    return this.getPlayableSongIndices().length;
  }

  hasPrevSong(): boolean {
    if (this.viewingSongIndex === null) return false;
    const playable = this.getPlayableSongIndices();
    return playable.indexOf(this.viewingSongIndex) > 0;
  }

  hasNextSong(): boolean {
    if (this.viewingSongIndex === null) return false;
    const playable = this.getPlayableSongIndices();
    const pos = playable.indexOf(this.viewingSongIndex);
    return pos >= 0 && pos < playable.length - 1;
  }

  // =========================================================
  // LISTADO Y FILTROS
  // =========================================================

  get filteredPlaylists(): EventPlaylist[] {
    let list = [...this.playlists];

    if (this.filterMode === 'with-event') {
      list = list.filter(p => !!p.eventId);
    } else if (this.filterMode === 'general') {
      list = list.filter(p => !p.eventId);
    } else if (this.filterMode === 'offline') {
      // Incluir todas las playlists descargadas localmente (incluso si ya no están online)
      const offlineList = this.getCachedOfflinePlaylists();
      const byId = new Map<string, EventPlaylist>();
      offlineList.forEach(pl => {
        if (pl.id) byId.set(pl.id, pl);
      });
      list.forEach(pl => {
        if (pl.id && this.isPlaylistSavedOffline(pl.id)) {
          byId.set(pl.id, pl);
        }
      });
      list = Array.from(byId.values());
    }

    const term = this.searchTerm.trim().toLowerCase();
    if (term) {
      list = list.filter(p =>
        (p.name && p.name.toLowerCase().includes(term)) ||
        (p.description && p.description.toLowerCase().includes(term)) ||
        (p.eventTitle && p.eventTitle.toLowerCase().includes(term)) ||
        (p.eventDate && p.eventDate.toLowerCase().includes(term)) ||
        (p.songs || []).some(s => (s.title || '').toLowerCase().includes(term))
      );
    }

    return list;
  }

  get withEventCount(): number {
    return this.playlists.filter(p => !!p.eventId).length;
  }

  get generalCount(): number {
    return this.playlists.filter(p => !p.eventId).length;
  }

  get offlineCount(): number {
    return Object.keys(this.offlineCache || {}).length;
  }

  selectPlaylist(playlist: EventPlaylist) {
    this.selectedPlaylist = playlist;
    this.isLeadingLive =
      this.isAdmin &&
      !!playlist.liveSession?.active &&
      playlist.liveSession?.leaderUid === this.user?.uid;
    this.isFollowingDirector = false;
    this.lastSyncedLiveIndex = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  backToPlaylistsList() {
    this.stopAutoScroll();
    this.exitLyricsFullscreen();
    this.isFollowingDirector = false;
    this.isLeadingLive = false;
    this.selectedPlaylist = null;
    this.viewingSongIndex = null;
    this.showSongPickerModal = false;
    document.body.style.overflow = 'auto';
  }

  getEventById(eventId?: string | null): any | null {
    if (!eventId) return null;
    return this.events.find(e => e.id === eventId) || null;
  }

  getSongById(songId: string): any | null {
    if (!songId) return null;
    const live = this.allSongs.find(s => s.id === songId);
    if (live) return live;
    return this.offlineSongsMap[songId] || null;
  }

  // =========================================================
  // GUARDADO OFFLINE (SIN INTERNET)
  // =========================================================

  private loadOfflineCacheFromStorage() {
    try {
      const raw = localStorage.getItem(this.OFFLINE_CACHE_KEY);
      if (raw) {
        this.offlineCache = JSON.parse(raw) || {};
        this.rebuildOfflineSongsMap();
      }
    } catch {
      this.offlineCache = {};
    }
  }

  private rebuildOfflineSongsMap() {
    const merged: { [songId: string]: any } = {};
    Object.values(this.offlineCache).forEach(bundle => {
      if (bundle?.songsMap) {
        Object.assign(merged, bundle.songsMap);
      }
    });
    this.offlineSongsMap = merged;
  }

  private getCachedOfflinePlaylists(): EventPlaylist[] {
    return Object.values(this.offlineCache)
      .map(b => ({
        ...b.playlist,
        songs: this.normalizePlaylistSongs(b.playlist.songs || [])
      }))
      .sort((a, b) => (b.eventDate || '').localeCompare(a.eventDate || ''));
  }

  private hydrateFromOfflineCache(forceReplace = false) {
    this.loadOfflineCacheFromStorage();
    const cachedList = this.getCachedOfflinePlaylists();

    if (cachedList.length > 0 && (forceReplace || this.playlists.length === 0)) {
      this.playlists = cachedList;
    }
    this.loadingPlaylists = false;
    this.loadingSongs = false;
  }

  isPlaylistSavedOffline(playlistId?: string): boolean {
    return !!playlistId && !!this.offlineCache[playlistId];
  }

  savePlaylistOffline(playlist?: EventPlaylist, event?: Event) {
    if (event) event.stopPropagation();
    const target = playlist || this.selectedPlaylist;
    if (!target?.id) return;

    const songsMap: { [songId: string]: any } = {};
    (target.songs || []).forEach(item => {
      if (!this.isSection(item) && item.songId) {
        const song = this.getSongById(item.songId);
        if (song) {
          songsMap[item.songId] = {
            id: song.id,
            title: song.title || item.title,
            category: song.category || item.category || '',
            orderNumber: song.orderNumber ?? null,
            generalOrderNumber: song.generalOrderNumber ?? null,
            composers: song.composers || '',
            instrumentation: song.instrumentation || '',
            structure: song.structure || '',
            youtubeLink: song.youtubeLink || ''
          };
        }
      }
    });

    this.offlineCache[target.id] = {
      savedAt: new Date().toISOString(),
      playlist: {
        id: target.id,
        name: target.name,
        description: target.description || '',
        eventId: target.eventId || null,
        eventTitle: target.eventTitle || null,
        eventDate: target.eventDate || null,
        songs: this.normalizePlaylistSongs(target.songs || [])
      },
      songsMap
    };

    try {
      localStorage.setItem(this.OFFLINE_CACHE_KEY, JSON.stringify(this.offlineCache));
      this.rebuildOfflineSongsMap();
      this.showToast(`"${target.name}" guardada para usar sin internet`);
    } catch {
      Swal.fire('Espacio insuficiente', 'No se pudo guardar en el almacenamiento local del navegador.', 'warning');
    }
  }

  removePlaylistOffline(playlistId?: string, event?: Event) {
    if (event) event.stopPropagation();
    if (!playlistId || !this.offlineCache[playlistId]) return;
    delete this.offlineCache[playlistId];
    try {
      localStorage.setItem(this.OFFLINE_CACHE_KEY, JSON.stringify(this.offlineCache));
      this.rebuildOfflineSongsMap();
      if (this.isOfflineOnlyView) {
        this.playlists = this.getCachedOfflinePlaylists();
      }
      this.showToast('Eliminada del almacenamiento offline', 'info');
    } catch {}
  }

  // =========================================================
  // MODO "SEGUIR AL DIRECTOR" EN TIEMPO REAL
  // =========================================================

  async toggleLeadLiveSession() {
    if (!this.isAdmin || !this.selectedPlaylist?.id) return;

    if (this.isLeadingLive) {
      this.isLeadingLive = false;
      this.activeLiveLineIndex = null;
      this.showQuickCuePanel = false;
      this.clearScrollBroadcastTimer();
      try {
        await this.playlistService.updatePlaylist(this.selectedPlaylist.id, {
          liveSession: {
            active: false,
            currentIndex: this.viewingSongIndex ?? -1,
            activeLineIndex: null,
            isFullscreen: false,
            isNightMode: this.isNightMode,
            fontSize: this.lyricsFontSize,
            scrollRatio: 0,
            isAutoScrolling: false,
            autoScrollSpeed: this.autoScrollSpeed,
            leaderName: this.userProfile?.name || this.user?.email || 'Director',
            leaderUid: this.user?.uid || '',
            updatedAt: new Date()
          }
        });
        this.showToast('Dirección en vivo finalizada', 'info');
      } catch {
        Swal.fire('Error', 'No se pudo detener la sesión en vivo.', 'error');
      }
      return;
    }

    const playable = this.getPlayableSongIndices();
    if (playable.length === 0) {
      Swal.fire('Playlist vacía', 'Agrega canciones antes de iniciar la dirección en vivo.', 'info');
      return;
    }

    const startIdx = this.viewingSongIndex !== null ? this.viewingSongIndex : playable[0];
    this.isLeadingLive = true;
    this.isFollowingDirector = false;
    this.lastBroadcastScrollRatio = -1;

    try {
      if (this.viewingSongIndex === null) {
        this.openSongLyrics(startIdx);
      } else {
        await this.broadcastLiveState(startIdx, 0);
      }
      this.showToast('📡 Dirigiendo en vivo: canción, scroll y pantalla completa sincronizados');
    } catch {
      this.isLeadingLive = false;
      Swal.fire('Error', 'No se pudo iniciar la dirección en vivo.', 'error');
    }
  }

  private getCurrentScrollRatio(): number {
    const el = this.lyricsScrollContainer?.nativeElement;
    if (!el) return 0;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) return 0;
    return Math.max(0, Math.min(1, Number((el.scrollTop / maxScroll).toFixed(4))));
  }

  private async broadcastLiveState(
    overrideIndex?: number,
    overrideScrollRatio?: number,
    quickCue?: PlaylistLiveCue | null
  ) {
    if (!this.isLeadingLive || !this.selectedPlaylist?.id) return;

    const currentIndex =
      overrideIndex !== undefined ? overrideIndex : (this.viewingSongIndex !== null ? this.viewingSongIndex : -1);
    const scrollRatio =
      overrideScrollRatio !== undefined ? overrideScrollRatio : this.getCurrentScrollRatio();

    this.lastBroadcastScrollRatio = scrollRatio;
    this.lastScrollBroadcastTime = Date.now();

    const cueToPersist =
      quickCue !== undefined ? quickCue : (this.selectedPlaylist.liveSession?.quickCue || null);

    try {
      await this.playlistService.updatePlaylist(this.selectedPlaylist.id, {
        liveSession: {
          active: true,
          currentIndex,
          activeLineIndex: this.activeLiveLineIndex,
          isFullscreen: this.isLyricsFullscreen,
          isNightMode: this.isNightMode,
          fontSize: this.lyricsFontSize,
          scrollRatio,
          isAutoScrolling: this.isAutoScrolling,
          autoScrollSpeed: this.autoScrollSpeed,
          quickCue: cueToPersist,
          leaderName: this.userProfile?.name || this.user?.email || 'Director',
          leaderUid: this.user?.uid || '',
          updatedAt: new Date()
        }
      });
    } catch (err) {
      console.error('Error sincronizando estado en vivo:', err);
    }
  }

  toggleQuickCuePanel(event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isLeadingLive) return;
    this.showQuickCuePanel = !this.showQuickCuePanel;
    if (this.isLyricsFullscreen && this.showQuickCuePanel && this.hudHideTimer) {
      clearTimeout(this.hudHideTimer);
    }
  }

  async sendQuickCue(text: string, tone: 'info' | 'warning' | 'danger' | 'accent' = 'accent', event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isLeadingLive || !this.selectedPlaylist?.id) return;

    const cue: PlaylistLiveCue = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: text.trim(),
      tone,
      sentAt: Date.now()
    };

    this.showQuickCuePanel = false;
    this.lastSeenCueId = cue.id;
    this.displayLiveCueBanner(cue, false);
    await this.broadcastLiveState(undefined, undefined, cue);

    if (this.isLyricsFullscreen) {
      this.scheduleHudHide();
    }
  }

  async sendCustomQuickCue(event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isLeadingLive) return;

    this.showQuickCuePanel = false;
    const { value: customText, isConfirmed } = await Swal.fire({
      title: '📢 Mensaje rápido en vivo',
      input: 'text',
      inputPlaceholder: 'Ej: Solo violines, Acapella, 2 vueltas más...',
      showCancelButton: true,
      confirmButtonText: 'Enviar señal',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#189d98',
      inputValidator: v => (!v || !v.trim() ? 'Escribe un mensaje corto' : null)
    });

    if (isConfirmed && customText) {
      await this.sendQuickCue(`📢 ${customText.trim().toUpperCase()}`, 'warning');
    }
  }

  displayLiveCueBanner(cue: PlaylistLiveCue, vibrate = true) {
    this.activeLiveCue = cue;
    if (vibrate) {
      try {
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          navigator.vibrate([100, 50, 100]);
        }
      } catch {}
    }
    if (this.liveCueTimer) clearTimeout(this.liveCueTimer);
    this.liveCueTimer = setTimeout(() => {
      this.activeLiveCue = null;
    }, 5000);
  }

  dismissLiveCueBanner(event?: Event) {
    if (event) event.stopPropagation();
    this.activeLiveCue = null;
    if (this.liveCueTimer) {
      clearTimeout(this.liveCueTimer);
      this.liveCueTimer = null;
    }
  }

  onLyricsScroll() {
    if (!this.isLeadingLive || this.isApplyingRemoteScroll || this.viewingSongIndex === null) return;

    const ratio = this.getCurrentScrollRatio();
    const now = Date.now();
    // Si está en auto-scroll, enviar checkpoints cada 1.2s; si es scroll manual, cada 300ms
    const throttleMs = this.isAutoScrolling ? 1200 : 300;
    const minDelta = this.isAutoScrolling ? 0.025 : 0.01;

    if (Math.abs(ratio - this.lastBroadcastScrollRatio) < minDelta) return;

    if (now - this.lastScrollBroadcastTime >= throttleMs) {
      this.clearScrollBroadcastTimer();
      this.broadcastLiveState(undefined, ratio);
    } else {
      this.clearScrollBroadcastTimer();
      this.scrollBroadcastTimer = setTimeout(() => {
        if (this.isLeadingLive && this.viewingSongIndex !== null) {
          const latestRatio = this.getCurrentScrollRatio();
          if (Math.abs(latestRatio - this.lastBroadcastScrollRatio) >= 0.008) {
            this.broadcastLiveState(undefined, latestRatio);
          }
        }
      }, throttleMs);
    }
  }

  private clearScrollBroadcastTimer() {
    if (this.scrollBroadcastTimer) {
      clearTimeout(this.scrollBroadcastTimer);
      this.scrollBroadcastTimer = null;
    }
  }

  onLyricLineClick(lineIndex: number, lineKind: string, event: Event) {
    if (!this.isLeadingLive || lineKind === 'blank') return;
    event.stopPropagation();

    if (this.showQuickCuePanel) {
      this.showQuickCuePanel = false;
    }

    this.activeLiveLineIndex = this.activeLiveLineIndex === lineIndex ? null : lineIndex;
    this.broadcastLiveState();
  }

  toggleFullscreenHudManually(event: Event) {
    event.stopPropagation();
    this.showFullscreenHud = !this.showFullscreenHud;
    if (this.showFullscreenHud) {
      this.scheduleHudHide();
    } else if (this.hudHideTimer) {
      clearTimeout(this.hudHideTimer);
    }
  }

  private scrollHighlightedLineIntoView(lineIndex: number) {
    setTimeout(() => {
      const container = this.lyricsScrollContainer?.nativeElement;
      if (!container) return;
      const targetEl = container.querySelector(`[data-lyric-line="${lineIndex}"]`) as HTMLElement | null;
      if (!targetEl) return;

      this.isApplyingRemoteScroll = true;
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => {
        this.isApplyingRemoteScroll = false;
      }, 400);
    }, 60);
  }

  private stepLiveLinePointer(direction: 1 | -1) {
    if (!this.isLeadingLive || this.viewingSongIndex === null) return;
    const lines = this.getParsedLyricsLines();
    const nonBlankIndices = lines
      .map((l, idx) => (l.kind !== 'blank' ? idx : -1))
      .filter(idx => idx >= 0);
    if (nonBlankIndices.length === 0) return;

    let nextIdx: number;
    if (this.activeLiveLineIndex === null) {
      nextIdx = direction === 1 ? nonBlankIndices[0] : nonBlankIndices[nonBlankIndices.length - 1];
    } else {
      const pos = nonBlankIndices.indexOf(this.activeLiveLineIndex);
      const nextPos = Math.max(0, Math.min(nonBlankIndices.length - 1, pos + direction));
      nextIdx = nonBlankIndices[nextPos];
    }

    if (nextIdx !== this.activeLiveLineIndex) {
      this.activeLiveLineIndex = nextIdx;
      this.scrollHighlightedLineIntoView(nextIdx);
      this.broadcastLiveState();
    }
  }

  toggleFollowDirector() {
    if (!this.selectedPlaylist?.liveSession?.active) return;

    this.isFollowingDirector = !this.isFollowingDirector;
    if (this.isFollowingDirector) {
      this.isLeadingLive = false;
      this.lastSyncedLiveIndex = null;
      this.lastSyncedLineIndex = null;
      this.applyRemoteLiveState(this.selectedPlaylist);
      this.showToast(`🎯 Siguiendo en vivo a ${this.selectedPlaylist.liveSession.leaderName || 'Director'}`);
    } else {
      this.activeLiveLineIndex = null;
      this.lastSyncedLineIndex = null;
      this.stopAutoScroll();
      this.showToast('Dejaste de seguir al director', 'info');
    }
  }

  private handleLiveSessionUpdate(refreshed: EventPlaylist) {
    const live = refreshed.liveSession;
    if (!live || !live.active) {
      if (this.isFollowingDirector) {
        this.isFollowingDirector = false;
        this.activeLiveLineIndex = null;
        this.lastSyncedLineIndex = null;
        this.stopAutoScroll();
        this.showToast('El director finalizó la sesión en vivo', 'info');
      }
      this.isLeadingLive = false;
      return;
    }

    if (this.isFollowingDirector && live.leaderUid !== this.user?.uid) {
      this.applyRemoteLiveState(refreshed);
    }
  }

  private applyRemoteLiveState(playlist: EventPlaylist) {
    const live = playlist.liveSession;
    if (!live || !live.active) return;

    // 1. Sincronizar Modo Noche (el tamaño de letra queda a control personal de cada celular)
    if (typeof live.isNightMode === 'boolean' && live.isNightMode !== this.isNightMode) {
      this.isNightMode = live.isNightMode;
    }

    // 1b. Mostrar señal / mensaje rápido en vivo del director si es nuevo y reciente (< 15s)
    if (live.quickCue && live.quickCue.id && live.quickCue.id !== this.lastSeenCueId) {
      this.lastSeenCueId = live.quickCue.id;
      const ageMs = live.quickCue.sentAt ? Date.now() - Number(live.quickCue.sentAt) : 0;
      if (ageMs < 15000) {
        this.displayLiveCueBanner(live.quickCue, true);
      }
    }

    // 2. Si el director cerró el visor de letra (currentIndex < 0)
    if (live.currentIndex < 0) {
      if (this.viewingSongIndex !== null) {
        this.stopAutoScroll();
        this.exitLyricsFullscreen();
        this.viewingSongIndex = null;
        document.body.style.overflow = 'auto';
      }
      this.lastSyncedLiveIndex = -1;
      return;
    }

    // 3. Sincronizar canción activa
    const targetIdx = live.currentIndex;
    const songChanged = targetIdx !== this.lastSyncedLiveIndex || this.viewingSongIndex !== targetIdx;
    if (
      songChanged &&
      targetIdx >= 0 &&
      targetIdx < playlist.songs.length &&
      !this.isSection(playlist.songs[targetIdx])
    ) {
      this.lastSyncedLiveIndex = targetIdx;
      this.switchToSongPreservingView(targetIdx);
    }

    // 4. Sincronizar Pantalla Completa (vista CSS 100dvh + WakeLock sin requerir clic)
    if (typeof live.isFullscreen === 'boolean' && live.isFullscreen !== this.isLyricsFullscreen) {
      if (live.isFullscreen) {
        this.isLyricsFullscreen = true;
        this.showFullscreenHud = false;
        this.lockDocumentScroll(true);
        this.wakeLockService.enable();
      } else {
        this.exitLyricsFullscreen(true);
      }
    }

    // 5. Sincronizar velocidad y estado de Auto-scroll
    if (live.autoScrollSpeed) {
      this.autoScrollSpeed = live.autoScrollSpeed;
    }
    if (typeof live.isAutoScrolling === 'boolean') {
      if (live.isAutoScrolling && !this.isAutoScrolling) {
        this.startAutoScroll();
      } else if (!live.isAutoScrolling && this.isAutoScrolling) {
        this.stopAutoScroll();
      }
    }

    // 6. Sincronizar renglón señalado por el director (y centrarlo suavemente en pantalla)
    const incomingLine = typeof live.activeLineIndex === 'number' ? live.activeLineIndex : null;
    const lineChanged = incomingLine !== this.lastSyncedLineIndex;
    this.activeLiveLineIndex = incomingLine;
    this.lastSyncedLineIndex = incomingLine;

    if (incomingLine !== null && (lineChanged || songChanged)) {
      this.scrollHighlightedLineIntoView(incomingLine);
      return;
    }

    // 7. Sincronizar posición de scroll (por porcentaje de altura, compatible entre distintos teléfonos)
    if (typeof live.scrollRatio === 'number' && !isNaN(live.scrollRatio)) {
      const ratio = Math.max(0, Math.min(1, live.scrollRatio));
      setTimeout(() => {
        const el = this.lyricsScrollContainer?.nativeElement;
        if (!el) return;
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll <= 0) return;

        const targetTop = Math.round(ratio * maxScroll);
        const diff = Math.abs(el.scrollTop - targetTop);
        // Si ambos están en auto-scroll, solo corregir si se desfasó más de 30px
        const threshold = this.isAutoScrolling ? 30 : 10;
        if (diff >= threshold) {
          this.isApplyingRemoteScroll = true;
          el.scrollTo({ top: targetTop, behavior: songChanged ? 'auto' : 'smooth' });
          setTimeout(() => {
            this.isApplyingRemoteScroll = false;
          }, 350);
        }
      }, songChanged ? 80 : 20);
    }
  }

  // =========================================================
  // CREAR / EDITAR / DUPLICAR / ELIMINAR PLAYLIST (ADMIN)
  // =========================================================

  openCreatePlaylistModal(preselectedEventId?: string) {
    if (!this.isAdmin) return;
    this.editingPlaylistId = null;

    let defaultName = '';
    let defaultDate = '';
    if (preselectedEventId) {
      const ev = this.getEventById(preselectedEventId);
      if (ev) {
        defaultName = ev.title || '';
        defaultDate = ev.date || '';
      }
    }

    this.playlistForm = {
      name: defaultName,
      description: '',
      eventId: preselectedEventId || '',
      eventDate: defaultDate
    };
    this.showPlaylistFormModal = true;
    document.body.style.overflow = 'hidden';
  }

  openEditPlaylistModal(playlist: EventPlaylist, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin || !playlist.id) return;

    this.editingPlaylistId = playlist.id;
    this.playlistForm = {
      name: playlist.name || '',
      description: playlist.description || '',
      eventId: playlist.eventId || '',
      eventDate: playlist.eventDate || ''
    };
    this.showPlaylistFormModal = true;
    document.body.style.overflow = 'hidden';
  }

  closePlaylistFormModal() {
    this.showPlaylistFormModal = false;
    this.editingPlaylistId = null;
    document.body.style.overflow = 'auto';
  }

  onEventSelectionChange() {
    if (!this.playlistForm.eventId) return;
    const ev = this.getEventById(this.playlistForm.eventId);
    if (ev) {
      if (!this.playlistForm.name.trim()) {
        this.playlistForm.name = ev.title || '';
      }
      if (ev.date) {
        this.playlistForm.eventDate = ev.date;
      }
    }
  }

  async savePlaylistForm() {
    if (!this.isAdmin || this.isSaving) return;

    const cleanName = this.playlistForm.name.trim();
    if (!cleanName) {
      Swal.fire({
        icon: 'warning',
        title: 'Nombre requerido',
        text: 'Escribe un nombre para identificar la playlist.',
        confirmButtonColor: '#189d98'
      });
      return;
    }

    const linkedEvent = this.getEventById(this.playlistForm.eventId);
    const payload: Partial<EventPlaylist> = {
      name: cleanName,
      description: (this.playlistForm.description || '').trim(),
      eventId: linkedEvent ? linkedEvent.id : null,
      eventTitle: linkedEvent ? (linkedEvent.title || null) : null,
      eventDate: linkedEvent?.date || this.playlistForm.eventDate || null
    };

    this.isSaving = true;
    try {
      if (this.editingPlaylistId) {
        await this.playlistService.updatePlaylist(this.editingPlaylistId, payload);
        this.closePlaylistFormModal();
        this.showToast('Playlist actualizada');
      } else {
        const docRef = await this.playlistService.createPlaylist({
          name: payload.name!,
          description: payload.description || '',
          eventId: payload.eventId || null,
          eventTitle: payload.eventTitle || null,
          eventDate: payload.eventDate || null,
          songs: [],
          createdBy: this.user?.uid || ''
        });
        this.closePlaylistFormModal();
        this.showToast('Playlist creada. ¡Ahora elige las canciones!');
        this.selectedPlaylist = {
          id: docRef.id,
          name: payload.name!,
          description: payload.description || '',
          eventId: payload.eventId || null,
          eventTitle: payload.eventTitle || null,
          eventDate: payload.eventDate || null,
          songs: []
        };
      }
    } catch (error) {
      console.error('Error guardando playlist:', error);
      Swal.fire('Error', 'No se pudo guardar la playlist.', 'error');
    } finally {
      this.isSaving = false;
    }
  }

  async duplicatePlaylist(playlist: EventPlaylist, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin || this.isSaving) return;

    const { value: newName, isConfirmed } = await Swal.fire({
      title: 'Duplicar Playlist',
      input: 'text',
      inputLabel: 'Nombre de la nueva copia',
      inputValue: `${playlist.name} (Copia)`,
      showCancelButton: true,
      confirmButtonText: 'Duplicar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#189d98',
      inputValidator: (v) => (!v || !v.trim() ? 'Escribe un nombre' : null)
    });

    if (!isConfirmed || !newName) return;

    this.isSaving = true;
    try {
      await this.playlistService.createPlaylist({
        name: newName.trim(),
        description: playlist.description || '',
        eventId: null,
        eventTitle: null,
        eventDate: null,
        songs: (playlist.songs || []).map((s, idx) => ({ ...s, order: idx + 1 })),
        createdBy: this.user?.uid || ''
      });
      this.showToast('Playlist duplicada');
    } catch (error) {
      console.error('Error duplicando playlist:', error);
      Swal.fire('Error', 'No se pudo duplicar la playlist.', 'error');
    } finally {
      this.isSaving = false;
    }
  }

  async deletePlaylist(playlist: EventPlaylist, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin || !playlist.id) return;

    const confirm = await Swal.fire({
      title: `¿Eliminar "${playlist.name}"?`,
      text: 'Se eliminará esta playlist de forma permanente (las canciones siguen en el cancionero).',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, eliminar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#dc2626'
    });

    if (!confirm.isConfirmed) return;

    try {
      await this.playlistService.deletePlaylist(playlist.id);
      this.removePlaylistOffline(playlist.id);
      if (this.selectedPlaylist?.id === playlist.id) {
        this.backToPlaylistsList();
      }
      this.showToast('Playlist eliminada');
    } catch (error) {
      console.error('Error eliminando playlist:', error);
      Swal.fire('Error', 'No se pudo eliminar la playlist.', 'error');
    }
  }

  // =========================================================
  // GESTIÓN DE CANCIONES, NOTAS MUSICALES Y SEPARADORES
  // =========================================================

  get currentItems(): PlaylistSongItem[] {
    return this.selectedPlaylist?.songs || [];
  }

  get currentSongs(): PlaylistSongItem[] {
    return this.currentItems.filter(i => !this.isSection(i));
  }

  isSongInCurrentPlaylist(songId: string): boolean {
    return this.currentItems.some(item => !this.isSection(item) && item.songId === songId);
  }

  getSongPositionInCurrentPlaylist(songId: string): number {
    const playable = this.currentSongs;
    const idx = playable.findIndex(item => item.songId === songId);
    return idx >= 0 ? idx + 1 : 0;
  }

  openSongPickerModal() {
    if (!this.isAdmin || !this.selectedPlaylist?.id) return;
    this.pickerSearchTerm = '';
    this.pickerCategoryFilter = 'all';
    this.showSongPickerModal = true;
    document.body.style.overflow = 'hidden';
  }

  closeSongPickerModal() {
    this.showSongPickerModal = false;
    document.body.style.overflow = 'auto';
  }

  getFilteredPickerSongs(): any[] {
    let result = [...this.allSongs];

    if (this.pickerCategoryFilter !== 'all') {
      result = result.filter(s => s.category === this.pickerCategoryFilter);
    }

    const term = this.pickerSearchTerm.trim().toLowerCase();
    if (term) {
      result = result.filter(s =>
        (s.title && s.title.toLowerCase().includes(term)) ||
        (s.category && s.category.toLowerCase().includes(term)) ||
        (s.composers && s.composers.toLowerCase().includes(term)) ||
        (s.orderNumber != null && (String(s.orderNumber) === term || ('#' + s.orderNumber).includes(term))) ||
        (s.generalOrderNumber != null && (String(s.generalOrderNumber) === term || ('#' + s.generalOrderNumber).includes(term)))
      );
    }

    return result.sort((a, b) => {
      if (this.pickerCategoryFilter === 'all') {
        const catCmp = (a.category || '').localeCompare(b.category || '');
        if (catCmp !== 0) return catCmp;
      }
      const numA = a.orderNumber != null && !isNaN(Number(a.orderNumber)) ? Number(a.orderNumber) : 999999;
      const numB = b.orderNumber != null && !isNaN(Number(b.orderNumber)) ? Number(b.orderNumber) : 999999;
      if (numA !== numB) return numA - numB;
      return (a.title || '').localeCompare(b.title || '');
    });
  }

  getCategorySongCount(category: string): number {
    return this.allSongs.filter(s => s.category === category).length;
  }

  private async persistSelectedItems(updatedItems: PlaylistSongItem[], toastMessage?: string) {
    const playlistId = this.selectedPlaylist?.id;
    if (!playlistId || !this.selectedPlaylist) return;

    const normalized = this.normalizePlaylistSongs(updatedItems);

    this.selectedPlaylist = {
      ...this.selectedPlaylist,
      songs: normalized
    };

    this.isSaving = true;
    try {
      await this.playlistService.updatePlaylist(playlistId, {
        songs: normalized
      });
      // Si estaba guardada offline, actualizar copia offline automáticamente
      if (this.isPlaylistSavedOffline(playlistId)) {
        this.savePlaylistOffline(this.selectedPlaylist);
      } else if (toastMessage) {
        this.showToast(toastMessage);
      }
    } catch (error) {
      console.error('Error actualizando canciones de la playlist:', error);
      Swal.fire('Error', 'No se pudieron guardar los cambios en la playlist.', 'error');
    } finally {
      this.isSaving = false;
    }
  }

  async toggleSongInPlaylist(song: any) {
    if (!this.isAdmin || this.isSaving || !this.selectedPlaylist?.id) return;
    const existingIdx = this.currentItems.findIndex(item => !this.isSection(item) && item.songId === song.id);

    if (existingIdx >= 0) {
      const updated = this.currentItems.filter((_, idx) => idx !== existingIdx);
      await this.persistSelectedItems(updated);
    } else {
      const updated: PlaylistSongItem[] = [
        ...this.currentItems,
        {
          itemType: 'song',
          songId: song.id,
          order: this.currentItems.length + 1,
          title: song.title || 'Sin título',
          category: song.category || '',
          note: '',
          musicalKey: '',
          capo: '',
          lead: ''
        }
      ];
      await this.persistSelectedItems(updated);
    }
  }

  async addCategoryToPlaylist(category: string) {
    if (!this.isAdmin || this.isSaving || !category || category === 'all') return;
    const songsInCat = this.allSongs
      .filter(s => s.category === category)
      .sort((a, b) => {
        const numA = a.orderNumber != null ? Number(a.orderNumber) : 999999;
        const numB = b.orderNumber != null ? Number(b.orderNumber) : 999999;
        if (numA !== numB) return numA - numB;
        return (a.title || '').localeCompare(b.title || '');
      });

    const toAdd = songsInCat.filter(s => !this.isSongInCurrentPlaylist(s.id));
    if (toAdd.length === 0) {
      this.showToast('Todas las canciones de esta carpeta ya están en la playlist', 'info');
      return;
    }

    const updated: PlaylistSongItem[] = [
      ...this.currentItems,
      ...toAdd.map((s, idx) => ({
        itemType: 'song' as const,
        songId: s.id,
        order: this.currentItems.length + idx + 1,
        title: s.title || 'Sin título',
        category: s.category || '',
        note: '',
        musicalKey: '',
        capo: '',
        lead: ''
      }))
    ];
    await this.persistSelectedItems(updated, `+${toAdd.length} canciones agregadas de "${category}"`);
  }

  async addSectionSeparator() {
    if (!this.isAdmin || this.isSaving || !this.selectedPlaylist?.id) return;

    const presetButtonsHtml = this.sectionPresets
      .map(
        p =>
          `<button type="button" class="swal-section-chip" data-preset="${p}" style="padding:6px 10px;border-radius:999px;border:1px solid #cbd5e1;background:#f8fafc;color:#1e293b;font-size:13px;font-weight:600;cursor:pointer;">${p}</button>`
      )
      .join('');

    const { value: title, isConfirmed } = await Swal.fire({
      title: '➖ Agregar separador / bloque',
      html: `
        <div style="text-align:left;display:flex;flex-direction:column;gap:10px;">
          <div style="font-size:13px;color:#64748b;">Elige un momento sugerido o escribe el tuyo:</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">${presetButtonsHtml}</div>
          <input id="swal-section-input" class="swal2-input" style="margin:6px 0 0 0;width:100%;" placeholder="Ej: ⛪ Ofertorio, 🎭 2do Set, 🎉 Serenata...">
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: 'Agregar separador',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#189d98',
      didOpen: () => {
        const input = document.getElementById('swal-section-input') as HTMLInputElement | null;
        document.querySelectorAll('.swal-section-chip').forEach(btn => {
          btn.addEventListener('click', () => {
            if (input) {
              input.value = btn.getAttribute('data-preset') || '';
              input.focus();
            }
          });
        });
      },
      preConfirm: () => {
        const input = document.getElementById('swal-section-input') as HTMLInputElement | null;
        const val = (input?.value || '').trim();
        if (!val) {
          Swal.showValidationMessage('Escribe un nombre para el separador');
          return false;
        }
        return val;
      }
    });

    if (!isConfirmed || !title) return;

    const updated: PlaylistSongItem[] = [
      ...this.currentItems,
      {
        itemType: 'section',
        sectionId: `sec-${Date.now()}`,
        songId: '',
        order: this.currentItems.length + 1,
        title
      }
    ];
    await this.persistSelectedItems(updated, `Separador "${title}" agregado`);
  }

  async editSectionSeparator(index: number, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin) return;
    const item = this.currentItems[index];
    if (!item || !this.isSection(item)) return;

    const { value: title, isConfirmed } = await Swal.fire({
      title: 'Editar separador',
      input: 'text',
      inputValue: item.title || '',
      showCancelButton: true,
      confirmButtonText: 'Guardar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#189d98',
      inputValidator: v => (!v || !v.trim() ? 'Escribe un título' : null)
    });

    if (isConfirmed && title) {
      const updated = this.currentItems.map((it, idx) =>
        idx === index ? { ...it, title: title.trim() } : it
      );
      await this.persistSelectedItems(updated, 'Separador actualizado');
    }
  }

  async removeItemFromPlaylist(index: number, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin || this.isSaving) return;
    if (index < 0 || index >= this.currentItems.length) return;
    const wasSection = this.isSection(this.currentItems[index]);
    const updated = this.currentItems.filter((_, idx) => idx !== index);
    await this.persistSelectedItems(updated, wasSection ? 'Separador eliminado' : 'Canción quitada de la playlist');
  }

  async clearCurrentPlaylistSongs() {
    if (!this.isAdmin || this.currentItems.length === 0) return;
    const confirm = await Swal.fire({
      title: '¿Vaciar toda la playlist?',
      text: `Se quitarán todos los elementos de "${this.selectedPlaylist?.name}".`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, vaciar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#dc2626'
    });
    if (confirm.isConfirmed) {
      await this.persistSelectedItems([], 'Playlist vaciada');
    }
  }

  async editSongMusicalCues(index: number, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin) return;
    const item = this.currentItems[index];
    if (!item || this.isSection(item)) return;

    const title = this.getSongById(item.songId)?.title || item.title;
    const esc = (v?: string) => (v || '').replace(/"/g, '&quot;');

    const { value: formValues, isConfirmed } = await Swal.fire({
      title: `🎼 Indicaciones · ${title}`,
      html: `
        <div style="text-align:left;display:flex;flex-direction:column;gap:10px;margin-top:6px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div>
              <label style="display:block;font-size:12px;font-weight:700;color:#334155;margin-bottom:4px;">🎼 Tono</label>
              <input id="cue-key" class="swal2-input" style="margin:0;width:100%;font-size:14px;" value="${esc(item.musicalKey)}" placeholder="Ej: Sol, La menor, Re">
            </div>
            <div>
              <label style="display:block;font-size:12px;font-weight:700;color:#334155;margin-bottom:4px;">🎸 Capo</label>
              <input id="cue-capo" class="swal2-input" style="margin:0;width:100%;font-size:14px;" value="${esc(item.capo)}" placeholder="Ej: Capo 2, Sin capo">
            </div>
          </div>
          <div>
            <label style="display:block;font-size:12px;font-weight:700;color:#334155;margin-bottom:4px;">🎤 Solista / Quién entra</label>
            <input id="cue-lead" class="swal2-input" style="margin:0;width:100%;font-size:14px;" value="${esc(item.lead)}" placeholder="Ej: Inicia bandurria / Solista: Luis">
          </div>
          <div>
            <label style="display:block;font-size:12px;font-weight:700;color:#334155;margin-bottom:4px;">📝 Nota adicional</label>
            <input id="cue-note" class="swal2-input" style="margin:0;width:100%;font-size:14px;" value="${esc(item.note)}" placeholder="Ej: 2 vueltas al coro, terminar suave...">
          </div>
        </div>
      `,
      focusConfirm: false,
      showCancelButton: true,
      confirmButtonText: 'Guardar indicaciones',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#189d98',
      preConfirm: () => {
        const keyEl = document.getElementById('cue-key') as HTMLInputElement | null;
        const capoEl = document.getElementById('cue-capo') as HTMLInputElement | null;
        const leadEl = document.getElementById('cue-lead') as HTMLInputElement | null;
        const noteEl = document.getElementById('cue-note') as HTMLInputElement | null;
        return {
          musicalKey: (keyEl?.value || '').trim(),
          capo: (capoEl?.value || '').trim(),
          lead: (leadEl?.value || '').trim(),
          note: (noteEl?.value || '').trim()
        };
      }
    });

    if (isConfirmed && formValues) {
      const updated = this.currentItems.map((s, idx) =>
        idx === index
          ? {
              ...s,
              musicalKey: formValues.musicalKey,
              capo: formValues.capo,
              lead: formValues.lead,
              note: formValues.note
            }
          : s
      );
      await this.persistSelectedItems(updated, 'Indicaciones guardadas');
    }
  }

  hasMusicalCues(item?: PlaylistSongItem | null): boolean {
    if (!item) return false;
    return !!(item.musicalKey || item.capo || item.lead || item.note);
  }

  // =========================================================
  // ORDENAMIENTO: BOTONES ↑/↓ Y DRAG & DROP
  // =========================================================

  async moveSongStep(index: number, direction: 'up' | 'down', event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin || this.isSaving) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= this.currentItems.length) return;

    const updated = [...this.currentItems];
    const [moved] = updated.splice(index, 1);
    updated.splice(targetIndex, 0, moved);
    await this.persistSelectedItems(updated);
  }

  onDragStart(event: DragEvent, index: number) {
    if (!this.isAdmin || this.isSaving) {
      event.preventDefault();
      return;
    }
    this.draggedSongIndex = index;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(index));
    }
  }

  onDragOver(event: DragEvent, index: number) {
    if (this.draggedSongIndex === null || this.draggedSongIndex === index) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    const target = event.currentTarget as HTMLElement | null;
    if (target) {
      const rect = target.getBoundingClientRect();
      this.dragDropPosition = (event.clientY - rect.top) < rect.height / 2 ? 'before' : 'after';
    }
    this.dragOverSongIndex = index;
  }

  onDragLeave(index: number) {
    if (this.dragOverSongIndex === index) {
      this.dragOverSongIndex = null;
    }
  }

  async onDrop(event: DragEvent, targetIndex: number) {
    event.preventDefault();
    const fromIndex = this.draggedSongIndex;
    const position = this.dragDropPosition;
    this.resetDragState();

    if (fromIndex === null || fromIndex === targetIndex) return;

    const updated = [...this.currentItems];
    const [moved] = updated.splice(fromIndex, 1);

    let insertIndex = targetIndex;
    if (fromIndex < targetIndex) {
      insertIndex = position === 'before' ? targetIndex - 1 : targetIndex;
    } else {
      insertIndex = position === 'before' ? targetIndex : targetIndex + 1;
    }

    insertIndex = Math.max(0, Math.min(updated.length, insertIndex));
    updated.splice(insertIndex, 0, moved);

    await this.persistSelectedItems(updated, 'Orden guardado');
  }

  onDragEnd() {
    this.resetDragState();
  }

  private resetDragState() {
    this.draggedSongIndex = null;
    this.dragOverSongIndex = null;
    this.dragDropPosition = 'before';
  }

  // =========================================================
  // COPIAR PARA WHATSAPP
  // =========================================================

  async copyPlaylistToClipboard(playlist?: EventPlaylist, event?: Event) {
    if (event) event.stopPropagation();
    const target = playlist || this.selectedPlaylist;
    if (!target || !target.songs || this.getPlaylistSongCount(target) === 0) {
      Swal.fire('Playlist vacía', 'Aún no hay canciones en esta playlist.', 'info');
      return;
    }

    let songCounter = 0;
    const lines = target.songs.map(item => {
      if (this.isSection(item)) {
        return `\n— *${item.title}* —`;
      }
      songCounter++;
      const liveSong = this.getSongById(item.songId);
      const title = liveSong?.title || item.title;
      const numTag = liveSong?.generalOrderNumber
        ? ` [Gral #${liveSong.generalOrderNumber}]`
        : (liveSong?.orderNumber ? ` [#${liveSong.orderNumber}]` : '');
      const cues: string[] = [];
      if (item.musicalKey) cues.push(`Tono: ${item.musicalKey}`);
      if (item.capo) cues.push(item.capo);
      if (item.lead) cues.push(item.lead);
      if (item.note) cues.push(item.note);
      const cueTag = cues.length > 0 ? ` (${cues.join(' · ')})` : '';
      return `${songCounter}. ${title}${numTag}${cueTag}`;
    });

    let header = `🎵 *Playlist: ${target.name}*`;
    if (target.eventTitle && target.eventTitle !== target.name) {
      header += `\n🎉 Evento: ${target.eventTitle}`;
    }
    if (target.eventDate) {
      header += `\n📅 Fecha: ${target.eventDate}`;
    }
    header += `\n🎶 Total: ${this.getPlaylistSongCount(target)} canciones\n\n`;

    try {
      await navigator.clipboard.writeText(header + lines.join('\n').trim());
      this.showToast('Playlist copiada para WhatsApp');
    } catch {
      Swal.fire('Error', 'No se pudo copiar la playlist al portapapeles.', 'error');
    }
  }

  // =========================================================
  // VISOR DE LETRA, PANTALLA COMPLETA, MODO NOCHE, AUTO-SCROLL, SWIPE
  // =========================================================

  openSongLyrics(index: number, preserveFullscreen = false) {
    if (index < 0 || index >= this.currentItems.length) return;
    if (this.isSection(this.currentItems[index])) return;

    this.stopAutoScroll();
    this.activeLiveLineIndex = null;
    this.viewingSongIndex = index;
    if (!preserveFullscreen) {
      this.isLyricsFullscreen = false;
    }
    document.body.style.overflow = 'hidden';
    this.resetLyricsScrollPosition();

    if (this.isLeadingLive) {
      this.broadcastLiveState(index, 0);
    }
  }

  private switchToSongPreservingView(index: number) {
    this.stopAutoScroll();
    this.activeLiveLineIndex = null;
    this.viewingSongIndex = index;
    document.body.style.overflow = 'hidden';
    this.resetLyricsScrollPosition();
    const item = this.currentItems[index];
    const songTitle = this.getSongById(item?.songId || '')?.title || item?.title || '';
    this.flashSwipeBanner(`${this.getCurrentPlayablePosition()}/${this.getTotalPlayableCount()} · ${songTitle}`);
  }

  closeSongLyrics() {
    this.stopAutoScroll();
    this.activeLiveLineIndex = null;
    this.showQuickCuePanel = false;
    this.viewingSongIndex = null;
    this.exitLyricsFullscreen(true);
    this.lockDocumentScroll(false);
    if (this.isLeadingLive) {
      this.broadcastLiveState(-1, 0);
    }
  }

  goToPrevSong() {
    if (this.viewingSongIndex === null) return;
    const playable = this.getPlayableSongIndices();
    const pos = playable.indexOf(this.viewingSongIndex);
    if (pos > 0) {
      const prevIdx = playable[pos - 1];
      this.switchToSongPreservingView(prevIdx);
      if (this.isLeadingLive) {
        this.broadcastLiveState(prevIdx, 0);
      }
    }
  }

  goToNextSong() {
    if (this.viewingSongIndex === null) return;
    const playable = this.getPlayableSongIndices();
    const pos = playable.indexOf(this.viewingSongIndex);
    if (pos >= 0 && pos < playable.length - 1) {
      const nextIdx = playable[pos + 1];
      this.switchToSongPreservingView(nextIdx);
      if (this.isLeadingLive) {
        this.broadcastLiveState(nextIdx, 0);
      }
    }
  }

  toggleNightMode(event?: Event) {
    if (event) event.stopPropagation();
    this.isNightMode = !this.isNightMode;
    try {
      localStorage.setItem(this.NIGHT_MODE_KEY, String(this.isNightMode));
    } catch {}
    if (this.isLyricsFullscreen) {
      this.scheduleHudHide();
    }
    if (this.isLeadingLive) {
      this.broadcastLiveState();
    }
  }

  toggleLyricsFullscreen() {
    if (this.isLyricsFullscreen) {
      this.exitLyricsFullscreen();
    } else {
      this.isLyricsFullscreen = true;
      this.showFullscreenHud = this.isLeadingLive;
      this.lockDocumentScroll(true);
      this.wakeLockService.enable();
      try {
        const docEl: any = document.documentElement;
        if (docEl.requestFullscreen) {
          docEl.requestFullscreen().catch(() => {});
        } else if (docEl.webkitRequestFullscreen) {
          docEl.webkitRequestFullscreen();
        }
      } catch {
        // Fallback CSS fullscreen (ej. iOS Safari)
      }
      if (this.isLeadingLive) {
        this.broadcastLiveState();
      }
    }
  }

  exitLyricsFullscreen(skipBroadcast = false) {
    this.isLyricsFullscreen = false;
    this.showFullscreenHud = false;
    this.stopAutoScroll();
    this.wakeLockService.disable();
    this.lockDocumentScroll(this.viewingSongIndex !== null);
    try {
      const doc: any = document;
      if (doc.fullscreenElement && doc.exitFullscreen) {
        doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
    } catch {}
    if (!skipBroadcast && this.isLeadingLive) {
      this.broadcastLiveState();
    }
  }

  private lockDocumentScroll(locked: boolean) {
    document.body.style.overflow = locked ? 'hidden' : 'auto';
    document.documentElement.style.overflow = locked ? 'hidden' : '';
    document.documentElement.style.overscrollBehavior = locked ? 'none' : '';
    document.body.style.overscrollBehavior = locked ? 'none' : '';
  }

  // Auto-scroll (Teleprompter)
  toggleAutoScroll(event?: Event) {
    if (event) event.stopPropagation();
    if (this.isAutoScrolling) {
      this.stopAutoScroll();
    } else {
      this.autoScrollSpeed = 'super-slow';
      this.startAutoScroll();
    }
    if (this.isLyricsFullscreen) {
      this.scheduleHudHide();
    }
    if (this.isLeadingLive) {
      this.broadcastLiveState();
    }
  }

  setAutoScrollSpeed(speed: 'super-slow' | 'slow' | 'medium' | 'fast', event?: Event) {
    if (event) event.stopPropagation();
    this.autoScrollSpeed = speed;
    if (this.isLyricsFullscreen) {
      this.scheduleHudHide();
    }
    if (this.isLeadingLive) {
      this.broadcastLiveState();
    }
  }

  cycleAutoScrollSpeed(event?: Event) {
    if (event) event.stopPropagation();
    const order: ('super-slow' | 'slow' | 'medium' | 'fast')[] = ['super-slow', 'slow', 'medium', 'fast'];
    const nextIdx = (order.indexOf(this.autoScrollSpeed) + 1) % order.length;
    this.autoScrollSpeed = order[nextIdx];
    if (this.isLyricsFullscreen) {
      this.scheduleHudHide();
    }
    if (this.isLeadingLive) {
      this.broadcastLiveState();
    }
  }

  getAutoScrollSpeedLabel(): string {
    switch (this.autoScrollSpeed) {
      case 'super-slow': return 'Súper lento';
      case 'slow': return 'Lento';
      case 'fast': return 'Rápido';
      default: return 'Normal';
    }
  }

  private startAutoScroll() {
    if (this.isAutoScrolling) return;
    this.isAutoScrolling = true;
    this.lastScrollFrameTime = performance.now();
    this.scrollSubpixelAcc = 0;

    const step = (now: number) => {
      if (!this.isAutoScrolling) return;
      const el = this.lyricsScrollContainer?.nativeElement;
      if (el) {
        const dtSec = Math.min((now - this.lastScrollFrameTime) / 1000, 0.1);
        this.lastScrollFrameTime = now;

        const maxScroll = el.scrollHeight - el.clientHeight;
        if (el.scrollTop >= maxScroll - 1) {
          this.stopAutoScroll();
          return;
        }

        this.scrollSubpixelAcc += this.speedPxPerSec[this.autoScrollSpeed] * dtSec;
        if (this.scrollSubpixelAcc >= 1) {
          const wholePx = Math.floor(this.scrollSubpixelAcc);
          el.scrollTop += wholePx;
          this.scrollSubpixelAcc -= wholePx;
        }
      }
      this.autoScrollRafId = requestAnimationFrame(step);
    };

    this.autoScrollRafId = requestAnimationFrame(step);
  }

  stopAutoScroll() {
    this.isAutoScrolling = false;
    if (this.autoScrollRafId !== null) {
      cancelAnimationFrame(this.autoScrollRafId);
      this.autoScrollRafId = null;
    }
  }

  private resetLyricsScrollPosition() {
    setTimeout(() => {
      const el = this.lyricsScrollContainer?.nativeElement;
      if (el) {
        el.scrollTop = 0;
      }
    }, 0);
  }

  // Gestos táctiles: Swipe izquierda/derecha y tap para HUD discreto en pantalla completa
  onLyricsTouchStart(event: TouchEvent) {
    if (event.touches.length !== 1) return;
    this.touchStartX = event.touches[0].clientX;
    this.touchStartY = event.touches[0].clientY;
    this.touchStartTime = Date.now();
  }

  onLyricsTouchEnd(event: TouchEvent) {
    if (!event.changedTouches || event.changedTouches.length !== 1) return;
    const dx = event.changedTouches[0].clientX - this.touchStartX;
    const dy = event.changedTouches[0].clientY - this.touchStartY;
    const dt = Date.now() - this.touchStartTime;

    // Swipe horizontal claro -> cambiar de canción
    if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.4 && dt < 700) {
      if (dx < 0 && this.hasNextSong()) {
        this.goToNextSong();
      } else if (dx > 0 && this.hasPrevSong()) {
        this.goToPrevSong();
      }
      return;
    }
  }

  onFullscreenAreaClick() {
    if (!this.isLyricsFullscreen) return;
    if (this.showQuickCuePanel) {
      this.showQuickCuePanel = false;
      if (!this.isLeadingLive) {
        this.scheduleHudHide();
      }
      return;
    }
    // Para el director en vivo los controles permanecen siempre visibles
    if (this.isLeadingLive) return;

    this.showFullscreenHud = !this.showFullscreenHud;
    if (this.showFullscreenHud) {
      this.scheduleHudHide();
    } else if (this.hudHideTimer) {
      clearTimeout(this.hudHideTimer);
    }
  }

  private scheduleHudHide() {
    if (this.isLeadingLive) {
      this.showFullscreenHud = true;
      return;
    }
    if (this.hudHideTimer) clearTimeout(this.hudHideTimer);
    this.hudHideTimer = setTimeout(() => {
      this.showFullscreenHud = false;
    }, 4000);
  }

  private flashSwipeBanner(text: string) {
    this.swipeBannerText = text;
    if (this.swipeBannerTimer) clearTimeout(this.swipeBannerTimer);
    this.swipeBannerTimer = setTimeout(() => {
      this.swipeBannerText = '';
    }, 1500);
  }

  private clearTimers() {
    if (this.hudHideTimer) clearTimeout(this.hudHideTimer);
    if (this.swipeBannerTimer) clearTimeout(this.swipeBannerTimer);
    if (this.liveCueTimer) clearTimeout(this.liveCueTimer);
    this.clearScrollBroadcastTimer();
  }

  // =========================================================
  // RESALTADO AUTOMÁTICO DE CORO, BIS Y ACORDES
  // =========================================================

  getParsedLyricsLines(): ParsedLyricLine[] {
    const raw = this.getViewingSong()?.structure || 'No hay letra registrada para esta canción.';
    if (raw === this.cachedLyricsSource) {
      return this.cachedParsedLines;
    }

    const lines = String(raw).split(/\r?\n/);
    this.cachedLyricsSource = raw;
    this.cachedParsedLines = lines.map(line => this.classifyLyricLine(line));
    return this.cachedParsedLines;
  }

  private classifyLyricLine(line: string): ParsedLyricLine {
    const trimmed = line.trim();
    if (!trimmed) {
      return { text: '', kind: 'blank' };
    }

    // Etiquetas de sección: (Coro), Coro, [Coro], (Estrofa), (Intro), (Puente), (Instrumentación), (Porra)
    if (
      /^[\(\[]?\s*(coro|estrofa(\s*\d+)?|intro(ducción)?|puente|final|instrumentaci[oó]n|intermedio|porra|pre-?coro|verso(\s*\d+)?|canta|solo)\s*[\)\]]?:?$/i.test(
        trimmed
      )
    ) {
      return { text: trimmed, kind: 'section' };
    }

    // Líneas de acordes (ej. "SOL  Mim", "DO  RE", "Am Dm G7", "C  F  G", "La  Mi7  Re")
    if (this.isChordLine(trimmed)) {
      return { text: line, kind: 'chords' };
    }

    // Líneas con indicación de repetición como (Bis), (X2), (2x), (2), (3)
    if (/\((bis|x\d+|\d+x|\d+)\)/i.test(trimmed)) {
      return { text: line, kind: 'repeat' };
    }

    return { text: line, kind: 'lyric' };
  }

  private isChordLine(trimmed: string): boolean {
    const tokens = trimmed.split(/[\s,–—-]+/).filter(Boolean);
    if (tokens.length === 0 || tokens.length > 14) return false;

    const chordRegex =
      /^([A-G](#|b)?(m|maj|min|dim|aug|sus|add)?\d*((\/[A-G](#|b)?))?|(DO|RE|MI|FA|SOL|LA|SI|Do|Re|Mi|Fa|Sol|La|Si)(#|b)?(m|M|maj|min|dim|aug|sus)?\d*(\/(DO|RE|MI|FA|SOL|LA|SI|Do|Re|Mi|Fa|Sol|La|Si)(#|b)?)?)$/;

    if (!tokens.every(t => chordRegex.test(t))) {
      return false;
    }

    // Evitar falsos positivos con palabras cortas comunes en español ("La", "Mi", "Si", "Sol")
    const plainSpanishWords = new Set(['la', 'mi', 'si', 'fa', 're', 'do', 'sol']);
    const hasExplicitChordSignal = tokens.some(
      t =>
        /[#b0-9\/]/.test(t) ||
        /^[A-G](m|maj|min|dim|aug|sus)?/.test(t) ||
        /^(DO|RE|MI|FA|SOL|LA|SI)$/.test(t) ||
        /^(Do|Re|Mi|Fa|Sol|La|Si)m/.test(t)
    );

    if (tokens.length === 1) {
      return hasExplicitChordSignal && !plainSpanishWords.has(tokens[0].toLowerCase());
    }

    return hasExplicitChordSignal;
  }

  getEffectiveLyricsFontSize(): number {
    return this.lyricsFontSize;
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    if (this.isLyricsFullscreen) {
      this.exitLyricsFullscreen();
    }
  }

  @HostListener('document:keydown.arrowright')
  onArrowRightKey() {
    if (this.viewingSongIndex !== null && this.hasNextSong()) {
      this.goToNextSong();
    }
  }

  @HostListener('document:keydown.arrowleft')
  onArrowLeftKey() {
    if (this.viewingSongIndex !== null && this.hasPrevSong()) {
      this.goToPrevSong();
    }
  }

  @HostListener('document:keydown.arrowdown', ['$event'])
  onArrowDownKey(event: KeyboardEvent) {
    if (this.isLeadingLive && this.viewingSongIndex !== null) {
      event.preventDefault();
      this.stepLiveLinePointer(1);
    }
  }

  @HostListener('document:keydown.arrowup', ['$event'])
  onArrowUpKey(event: KeyboardEvent) {
    if (this.isLeadingLive && this.viewingSongIndex !== null) {
      event.preventDefault();
      this.stepLiveLinePointer(-1);
    }
  }

  @HostListener('document:fullscreenchange')
  @HostListener('document:webkitfullscreenchange')
  onFullscreenChange() {
    const doc: any = document;
    if (!doc.fullscreenElement && !doc.webkitFullscreenElement && this.isLyricsFullscreen) {
      this.isLyricsFullscreen = false;
      this.showFullscreenHud = false;
      this.stopAutoScroll();
      this.wakeLockService.disable();
      if (this.isLeadingLive) {
        this.broadcastLiveState();
      }
    }
  }

  getViewingItem(): PlaylistSongItem | null {
    if (this.viewingSongIndex === null) return null;
    return this.currentItems[this.viewingSongIndex] || null;
  }

  getViewingSong(): any | null {
    const item = this.getViewingItem();
    if (!item || this.isSection(item)) return null;
    return this.getSongById(item.songId);
  }

  zoomLyricsIn(event?: Event) {
    if (event) event.stopPropagation();
    if (this.lyricsFontSize < this.maxLyricsFontSize) {
      this.lyricsFontSize = Math.min(this.maxLyricsFontSize, this.lyricsFontSize + 2);
      this.saveFontSizePreference();
      if (this.isLyricsFullscreen) this.scheduleHudHide();
    }
  }

  zoomLyricsOut(event?: Event) {
    if (event) event.stopPropagation();
    if (this.lyricsFontSize > this.minLyricsFontSize) {
      this.lyricsFontSize = Math.max(this.minLyricsFontSize, this.lyricsFontSize - 2);
      this.saveFontSizePreference();
      if (this.isLyricsFullscreen) this.scheduleHudHide();
    }
  }

  resetLyricsZoom(event?: Event) {
    if (event) event.stopPropagation();
    this.lyricsFontSize = 18;
    this.saveFontSizePreference();
    if (this.isLyricsFullscreen) this.scheduleHudHide();
  }

  private saveFontSizePreference() {
    try {
      localStorage.setItem(this.FONT_SIZE_KEY, String(this.lyricsFontSize));
    } catch {}
  }

  openLinkedEvent(eventId?: string | null, event?: Event) {
    if (event) event.stopPropagation();
    if (!eventId) return;
    this.router.navigate(['/event-details', eventId], {
      queryParams: { returnUrl: '/playlists' }
    });
  }

  private showToast(title: string, icon: 'success' | 'info' | 'warning' = 'success') {
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon,
      title,
      showConfirmButton: false,
      timer: 1900,
      timerProgressBar: true
    });
  }
}
