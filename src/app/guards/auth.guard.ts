import { Injectable } from '@angular/core';
import { ActivatedRouteSnapshot, CanActivate, Router, RouterStateSnapshot } from '@angular/router';
import { AngularFireAuth } from '@angular/fire/compat/auth';
import { Observable, of } from 'rxjs';
import { map } from 'rxjs/operators';

@Injectable({
  providedIn: 'root'
})
export class AuthGuard implements CanActivate {
  private readonly OFFLINE_PLAYLISTS_KEY = 'estudiantina_offline_playlists_v1';

  constructor(
    private afAuth: AngularFireAuth,
    private router: Router
  ) {}

  private hasSavedOfflinePlaylists(): boolean {
    try {
      const raw = localStorage.getItem(this.OFFLINE_PLAYLISTS_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return !!parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0;
    } catch {
      return false;
    }
  }

  canActivate(route: ActivatedRouteSnapshot, state: RouterStateSnapshot): Observable<boolean> {
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    const isPlaylistsRoute = state?.url?.startsWith('/playlists');
    const wantsOfflineOnly = route?.queryParams?.['offlineOnly'] === 'true';

    if (isPlaylistsRoute && this.hasSavedOfflinePlaylists() && (isOffline || wantsOfflineOnly)) {
      return of(true);
    }

    return this.afAuth.authState.pipe(
      map(user => {
        if (user) {
          return true;
        } else {
          this.router.navigate(['/']);
          return false;
        }
      })
    );
  }
}