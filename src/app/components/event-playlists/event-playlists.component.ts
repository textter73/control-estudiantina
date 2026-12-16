import { Component, OnInit, OnDestroy, HostListener } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AngularFirestore } from '@angular/fire/compat/firestore';
import { AngularFireAuth } from '@angular/fire/compat/auth';
import { SongbookService } from '../../services/songbook.service';
import {
  EventPlaylist,
  EventPlaylistService,
  PlaylistSongItem
} from '../../services/event-playlist.service';
import Swal from 'sweetalert2';

@Component({
  selector: 'app-event-playlists',
  templateUrl: './event-playlists.component.html',
  styleUrls: ['./event-playlists.component.css']
})
export class EventPlaylistsComponent implements OnInit, OnDestroy {
  user: any = null;
  userProfile: any = null;
  isAdmin = false;

  // Datos principales
  playlists: EventPlaylist[] = [];
  events: any[] = [];
  allSongs: any[] = [];
  songCategories: string[] = [];
  loadingPlaylists = true;
  loadingSongs = true;

  // Vista activa: listado de playlists o detalle de una playlist
  selectedPlaylist: EventPlaylist | null = null;
  isSaving = false;

  // Filtros del listado
  searchTerm = '';
  filterMode: 'all' | 'with-event' | 'general' = 'all';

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

  // Drag & Drop para ordenar canciones
  draggedSongIndex: number | null = null;
  dragOverSongIndex: number | null = null;
  dragDropPosition: 'before' | 'after' = 'before';

  // Modal visor de letra (Modo presentación)
  viewingSongIndex: number | null = null;
  isLyricsFullscreen = false;
  lyricsFontSize = 18;
  readonly minLyricsFontSize = 14;
  readonly maxLyricsFontSize = 36;
  private wakeLockSentinel: any = null;

  private pendingEventIdParam: string | null = null;
  private handledRouteParam = false;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private afAuth: AngularFireAuth,
    private firestore: AngularFirestore,
    private songbookService: SongbookService,
    private playlistService: EventPlaylistService
  ) {}

  ngOnInit() {
    this.pendingEventIdParam = this.route.snapshot.queryParams['eventId'] || null;

    this.afAuth.authState.subscribe(async (user) => {
      if (!user) {
        this.router.navigate(['/']);
        return;
      }
      this.user = user;
      const userDoc = await this.firestore.collection('users').doc(user.uid).get().toPromise();
      this.userProfile = userDoc?.data();
      this.isAdmin = !!this.userProfile?.profiles?.includes('administrador');

      this.loadPlaylists();
      this.loadEvents();
      this.loadSongs();
    });
  }

  goBack() {
    const returnUrl = this.route.snapshot.queryParams['returnUrl'];
    if (returnUrl) {
      this.router.navigate([returnUrl]);
    } else {
      this.router.navigate(['/dashboard']);
    }
  }

  loadPlaylists() {
    this.loadingPlaylists = true;
    this.playlistService.getPlaylists().subscribe((items: EventPlaylist[]) => {
      this.playlists = (items || [])
        .map(pl => ({
          ...pl,
          songs: [...(pl.songs || [])]
            .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
            .map((s, idx) => ({
              songId: s.songId,
              order: idx + 1,
              title: s.title || '',
              category: s.category || '',
              note: s.note || ''
            }))
        }))
        .sort((a, b) => {
          const dateA = a.eventDate || '';
          const dateB = b.eventDate || '';
          if (dateA && dateB && dateA !== dateB) return dateB.localeCompare(dateA);
          const updA = a.updatedAt?.toDate ? a.updatedAt.toDate().getTime() : 0;
          const updB = b.updatedAt?.toDate ? b.updatedAt.toDate().getTime() : 0;
          return updB - updA;
        });

      if (this.selectedPlaylist?.id) {
        const refreshed = this.playlists.find(p => p.id === this.selectedPlaylist!.id);
        this.selectedPlaylist = refreshed || null;
      }

      this.loadingPlaylists = false;
      this.tryHandleEventIdParam();
    });
  }

  loadEvents() {
    this.firestore
      .collection('events', ref => ref.orderBy('date', 'desc'))
      .valueChanges({ idField: 'id' })
      .subscribe((events: any[]) => {
        this.events = events || [];
        this.tryHandleEventIdParam();
      });
  }

  loadSongs() {
    this.loadingSongs = true;
    this.songbookService.getSongs().subscribe((res: any) => {
      this.allSongs = res.map((doc: any) => ({ id: doc.payload.doc.id, ...doc.payload.doc.data() }));
      const uniqueCats = [...new Set(this.allSongs.map(s => s.category).filter(Boolean))];
      this.songCategories = uniqueCats.sort((a, b) => a.localeCompare(b));
      this.loadingSongs = false;
    });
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
  // LISTADO Y FILTROS
  // =========================================================

  get filteredPlaylists(): EventPlaylist[] {
    let list = [...this.playlists];

    if (this.filterMode === 'with-event') {
      list = list.filter(p => !!p.eventId);
    } else if (this.filterMode === 'general') {
      list = list.filter(p => !p.eventId);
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

  selectPlaylist(playlist: EventPlaylist) {
    this.selectedPlaylist = playlist;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  backToPlaylistsList() {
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
    return this.allSongs.find(s => s.id === songId) || null;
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
        // Abrir automáticamente la playlist recién creada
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
  // GESTIÓN DE CANCIONES DENTRO DE LA PLAYLIST SELECCIONADA
  // =========================================================

  get currentSongs(): PlaylistSongItem[] {
    return this.selectedPlaylist?.songs || [];
  }

  isSongInCurrentPlaylist(songId: string): boolean {
    return this.currentSongs.some(item => item.songId === songId);
  }

  getSongPositionInCurrentPlaylist(songId: string): number {
    const idx = this.currentSongs.findIndex(item => item.songId === songId);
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

  private async persistSelectedSongs(updatedSongs: PlaylistSongItem[], toastMessage?: string) {
    const playlistId = this.selectedPlaylist?.id;
    if (!playlistId || !this.selectedPlaylist) return;

    const normalized: PlaylistSongItem[] = updatedSongs.map((item, idx) => ({
      songId: item.songId,
      order: idx + 1,
      title: item.title || '',
      category: item.category || '',
      note: item.note || ''
    }));

    this.selectedPlaylist = {
      ...this.selectedPlaylist,
      songs: normalized
    };

    this.isSaving = true;
    try {
      await this.playlistService.updatePlaylist(playlistId, {
        songs: normalized
      });
      if (toastMessage) {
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
    const existingIdx = this.currentSongs.findIndex(item => item.songId === song.id);

    if (existingIdx >= 0) {
      const updated = this.currentSongs.filter((_, idx) => idx !== existingIdx);
      await this.persistSelectedSongs(updated);
    } else {
      const updated: PlaylistSongItem[] = [
        ...this.currentSongs,
        {
          songId: song.id,
          order: this.currentSongs.length + 1,
          title: song.title || 'Sin título',
          category: song.category || '',
          note: ''
        }
      ];
      await this.persistSelectedSongs(updated);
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
      ...this.currentSongs,
      ...toAdd.map((s, idx) => ({
        songId: s.id,
        order: this.currentSongs.length + idx + 1,
        title: s.title || 'Sin título',
        category: s.category || '',
        note: ''
      }))
    ];
    await this.persistSelectedSongs(updated, `+${toAdd.length} canciones agregadas de "${category}"`);
  }

  async removeSongFromPlaylist(index: number, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin || this.isSaving) return;
    if (index < 0 || index >= this.currentSongs.length) return;
    const updated = this.currentSongs.filter((_, idx) => idx !== index);
    await this.persistSelectedSongs(updated, 'Canción quitada de la playlist');
  }

  async clearCurrentPlaylistSongs() {
    if (!this.isAdmin || this.currentSongs.length === 0) return;
    const confirm = await Swal.fire({
      title: '¿Vaciar las canciones?',
      text: `Se quitarán las ${this.currentSongs.length} canciones de "${this.selectedPlaylist?.name}".`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, vaciar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#dc2626'
    });
    if (confirm.isConfirmed) {
      await this.persistSelectedSongs([], 'Playlist vaciada');
    }
  }

  async editSongNote(index: number, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin) return;
    const item = this.currentSongs[index];
    if (!item) return;

    const { value: noteText, isConfirmed } = await Swal.fire({
      title: `Nota para "${this.getSongById(item.songId)?.title || item.title}"`,
      input: 'text',
      inputValue: item.note || '',
      inputPlaceholder: 'Ej: Entrada, Tono en Sol, Solo violín, 2 vueltas...',
      showCancelButton: true,
      confirmButtonText: 'Guardar nota',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#189d98'
    });

    if (isConfirmed) {
      const updated = this.currentSongs.map((s, idx) =>
        idx === index ? { ...s, note: (noteText || '').trim() } : s
      );
      await this.persistSelectedSongs(updated, 'Nota actualizada');
    }
  }

  // =========================================================
  // ORDENAMIENTO: BOTONES ↑/↓ Y DRAG & DROP
  // =========================================================

  async moveSongStep(index: number, direction: 'up' | 'down', event?: Event) {
    if (event) event.stopPropagation();
    if (!this.isAdmin || this.isSaving) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= this.currentSongs.length) return;

    const updated = [...this.currentSongs];
    const [moved] = updated.splice(index, 1);
    updated.splice(targetIndex, 0, moved);
    await this.persistSelectedSongs(updated);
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

    const updated = [...this.currentSongs];
    const [moved] = updated.splice(fromIndex, 1);

    let insertIndex = targetIndex;
    if (fromIndex < targetIndex) {
      insertIndex = position === 'before' ? targetIndex - 1 : targetIndex;
    } else {
      insertIndex = position === 'before' ? targetIndex : targetIndex + 1;
    }

    insertIndex = Math.max(0, Math.min(updated.length, insertIndex));
    updated.splice(insertIndex, 0, moved);

    await this.persistSelectedSongs(updated, 'Orden guardado');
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
  // COPIAR PARA WHATSAPP Y VISOR DE LETRA (MODO PRESENTACIÓN)
  // =========================================================

  async copyPlaylistToClipboard(playlist?: EventPlaylist, event?: Event) {
    if (event) event.stopPropagation();
    const target = playlist || this.selectedPlaylist;
    if (!target || !target.songs || target.songs.length === 0) {
      Swal.fire('Playlist vacía', 'Aún no hay canciones en esta playlist.', 'info');
      return;
    }

    const lines = target.songs.map((item, idx) => {
      const liveSong = this.getSongById(item.songId);
      const title = liveSong?.title || item.title;
      const numTag = liveSong?.generalOrderNumber
        ? ` [Gral #${liveSong.generalOrderNumber}]`
        : (liveSong?.orderNumber ? ` [#${liveSong.orderNumber}]` : '');
      const noteTag = item.note ? ` — ${item.note}` : '';
      return `${idx + 1}. ${title}${numTag}${noteTag}`;
    });

    let header = `🎵 *Playlist: ${target.name}*`;
    if (target.eventTitle && target.eventTitle !== target.name) {
      header += `\n🎉 Evento: ${target.eventTitle}`;
    }
    if (target.eventDate) {
      header += `\n📅 Fecha: ${target.eventDate}`;
    }
    header += `\n🎶 Total: ${target.songs.length} canciones\n\n`;

    try {
      await navigator.clipboard.writeText(header + lines.join('\n'));
      this.showToast('Playlist copiada para WhatsApp');
    } catch (err) {
      Swal.fire('Error', 'No se pudo copiar la playlist al portapapeles.', 'error');
    }
  }

  openSongLyrics(index: number) {
    if (index < 0 || index >= this.currentSongs.length) return;
    this.viewingSongIndex = index;
    this.isLyricsFullscreen = false;
    document.body.style.overflow = 'hidden';
  }

  closeSongLyrics() {
    this.exitLyricsFullscreen();
    this.viewingSongIndex = null;
    document.body.style.overflow = 'auto';
  }

  toggleLyricsFullscreen() {
    if (this.isLyricsFullscreen) {
      this.exitLyricsFullscreen();
    } else {
      this.isLyricsFullscreen = true;
      this.requestWakeLock();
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
    }
  }

  exitLyricsFullscreen() {
    this.isLyricsFullscreen = false;
    this.releaseWakeLock();
    try {
      const doc: any = document;
      if (doc.fullscreenElement && doc.exitFullscreen) {
        doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
    } catch {
      // Ignorar si no estaba en fullscreen nativo
    }
  }

  private async requestWakeLock() {
    try {
      const nav: any = navigator;
      if (nav?.wakeLock?.request) {
        this.wakeLockSentinel = await nav.wakeLock.request('screen');
      }
    } catch {
      // No soportado o rechazado por el navegador
    }
  }

  private releaseWakeLock() {
    try {
      if (this.wakeLockSentinel) {
        this.wakeLockSentinel.release().catch(() => {});
        this.wakeLockSentinel = null;
      }
    } catch {
      this.wakeLockSentinel = null;
    }
  }

  ngOnDestroy() {
    this.releaseWakeLock();
  }

  getEffectiveLyricsFontSize(): number {
    return this.isLyricsFullscreen ? Math.max(this.lyricsFontSize, 22) : this.lyricsFontSize;
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    if (this.isLyricsFullscreen) {
      this.exitLyricsFullscreen();
    }
  }

  @HostListener('document:fullscreenchange')
  @HostListener('document:webkitfullscreenchange')
  onFullscreenChange() {
    const doc: any = document;
    if (!doc.fullscreenElement && !doc.webkitFullscreenElement && this.isLyricsFullscreen) {
      this.isLyricsFullscreen = false;
    }
  }

  goToPrevSong() {
    if (this.viewingSongIndex !== null && this.viewingSongIndex > 0) {
      this.viewingSongIndex--;
    }
  }

  goToNextSong() {
    if (this.viewingSongIndex !== null && this.viewingSongIndex < this.currentSongs.length - 1) {
      this.viewingSongIndex++;
    }
  }

  getViewingItem(): PlaylistSongItem | null {
    if (this.viewingSongIndex === null) return null;
    return this.currentSongs[this.viewingSongIndex] || null;
  }

  getViewingSong(): any | null {
    const item = this.getViewingItem();
    if (!item) return null;
    return this.getSongById(item.songId);
  }

  zoomLyricsIn() {
    if (this.lyricsFontSize < this.maxLyricsFontSize) {
      this.lyricsFontSize += 2;
    }
  }

  zoomLyricsOut() {
    if (this.lyricsFontSize > this.minLyricsFontSize) {
      this.lyricsFontSize -= 2;
    }
  }

  resetLyricsZoom() {
    this.lyricsFontSize = 18;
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
