import { Injectable } from '@angular/core';
import { AngularFirestore } from '@angular/fire/compat/firestore';
import { Observable } from 'rxjs';

export interface PlaylistSongItem {
  songId: string;
  order: number;
  title: string;
  category?: string;
  note?: string;
}

export interface EventPlaylist {
  id?: string;
  name: string;
  description?: string;
  eventId?: string | null;
  eventTitle?: string | null;
  eventDate?: string | null;
  songs: PlaylistSongItem[];
  createdAt?: any;
  updatedAt?: any;
  createdBy?: string;
}

@Injectable({
  providedIn: 'root'
})
export class EventPlaylistService {
  private readonly collectionName = 'event-playlists';

  constructor(private firestore: AngularFirestore) {}

  getPlaylists(): Observable<EventPlaylist[]> {
    return this.firestore
      .collection<EventPlaylist>(this.collectionName)
      .valueChanges({ idField: 'id' });
  }

  createPlaylist(playlist: Omit<EventPlaylist, 'id'>) {
    return this.firestore.collection(this.collectionName).add({
      ...playlist,
      createdAt: new Date(),
      updatedAt: new Date()
    });
  }

  updatePlaylist(id: string, data: Partial<EventPlaylist>) {
    return this.firestore.collection(this.collectionName).doc(id).update({
      ...data,
      updatedAt: new Date()
    });
  }

  deletePlaylist(id: string) {
    return this.firestore.collection(this.collectionName).doc(id).delete();
  }
}
