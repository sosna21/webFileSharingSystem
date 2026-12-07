import { Injectable, inject, signal } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { UserApiService } from './api/user-api.service';
import { shareReplay } from 'rxjs/operators';

interface InFlightPhotoRequest {
  identity: object;
  observable: Observable<string | null>;
}

@Injectable({
  providedIn: 'root',
})
export class UserPhotoService {
  private readonly userApiService = inject(UserApiService);
  private readonly photoUrls = signal(new Map<string, string>());
  private readonly missingPhotoUrls = new Set<string>();
  private readonly inFlightRequests = new Map<
    string,
    InFlightPhotoRequest
  >();

  getPhotoUrl(photoUrl: string | null | undefined): string | null {
    if (!photoUrl) {
      return null;
    }

    return this.photoUrls().get(photoUrl) ?? null;
  }

  ensurePhotoLoaded(
    photoUrl: string | null | undefined,
  ): Observable<string | null> {
    if (!photoUrl) {
      return of(null);
    }

    const existingPhotoUrl = this.getPhotoUrl(photoUrl);
    if (existingPhotoUrl) {
      return of(existingPhotoUrl);
    }

    if (this.missingPhotoUrls.has(photoUrl)) {
      return of(null);
    }

    const existingRequest = this.inFlightRequests.get(photoUrl);
    if (existingRequest) {
      return existingRequest.observable;
    }

    const identity = {};
    const request = this.loadPhoto(photoUrl, identity).pipe(
      shareReplay({ bufferSize: 1, refCount: false }),
    );

    this.inFlightRequests.set(photoUrl, { identity, observable: request });
    return request;
  }

  refreshPhoto(photoUrl: string | null | undefined): Observable<string | null> {
    if (!photoUrl) {
      return of(null);
    }

    this.clearPhoto(photoUrl);

    return this.ensurePhotoLoaded(photoUrl);
  }

  clearPhoto(photoUrl: string | null | undefined): void {
    if (!photoUrl) {
      return;
    }

    this.missingPhotoUrls.delete(photoUrl);
    this.inFlightRequests.delete(photoUrl);

    const currentUrl = this.photoUrls().get(photoUrl);
    if (!currentUrl) {
      return;
    }

    URL.revokeObjectURL(currentUrl);

    this.photoUrls.update((current) => {
      const updated = new Map(current);
      updated.delete(photoUrl);
      return updated;
    });
  }

  private loadPhoto(
    photoUrl: string,
    requestIdentity: object,
  ): Observable<string | null> {
    const isCurrentRequest = () =>
      this.inFlightRequests.get(photoUrl)?.identity === requestIdentity;

    return this.userApiService.getUserPhoto(photoUrl).pipe(
      map((blob) => {
        const nextUrl = URL.createObjectURL(blob);
        if (!isCurrentRequest()) {
          URL.revokeObjectURL(nextUrl);
          return null;
        }

        this.inFlightRequests.delete(photoUrl);
        this.missingPhotoUrls.delete(photoUrl);

        const previousUrl = this.photoUrls().get(photoUrl);
        if (previousUrl) {
          URL.revokeObjectURL(previousUrl);
        }

        this.photoUrls.update((current) => {
          const updated = new Map(current);
          updated.set(photoUrl, nextUrl);
          return updated;
        });

        return nextUrl;
      }),
      catchError(() => {
        if (isCurrentRequest()) {
          this.inFlightRequests.delete(photoUrl);
          this.missingPhotoUrls.add(photoUrl);
        }

        return of(null);
      }),
    );
  }
}
