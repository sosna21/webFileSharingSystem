import { Injectable } from '@angular/core';
import { User } from '../models/user.model';

function isJwtPayload(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

@Injectable({
  providedIn: 'root',
})
export class JwtTokenService {
  private token?: string;
  private decodedToken?: Record<string, unknown>;

  public setTokenAndUpdateUserInfo(user: User) {
    const previousToken = this.token;
    const previousDecodedToken = this.decodedToken;
    const previousUserToken = user.token;
    const previousUserRoles = user.roles;

    try {
      this.setToken(user.token);
      this.updateUserInfo(user);
    } catch (error) {
      this.token = previousToken;
      this.decodedToken = previousDecodedToken;
      user.token = previousUserToken;
      user.roles = previousUserRoles;
      throw error;
    }
  }

  public setToken(token: string) {
    if (token) {
      this.token = token;
      this.decodedToken = undefined;
    }
  }

  public clearToken() {
    this.token = undefined;
    this.decodedToken = undefined;
  }

  public updateUserInfo(user: User) {
    const decodedToken = this.decodeToken();

    if (!decodedToken) {
      return;
    }

    const nameId = decodedToken['nameid'];
    const tokenUserId =
      typeof nameId === 'string' || typeof nameId === 'number'
        ? Number(nameId)
        : Number.NaN;
    if (
      !Number.isSafeInteger(tokenUserId) ||
      user.id !== tokenUserId
    ) {
      throw new Error('Token is invalid');
    }

    const roleClaim = decodedToken['role'];
    const roles =
      typeof roleClaim === 'string'
        ? [roleClaim]
        : Array.isArray(roleClaim)
          ? roleClaim.filter((role): role is string => typeof role === 'string')
          : [];

    user.roles = roles;
    user.token = this.token!;
  }

  public isTokenExpired(): boolean {
    if (!this.token) {
      return false;
    }

    try {
      const expiryTime = this.decodeToken()?.['exp'];
      if (typeof expiryTime !== 'number' || !Number.isFinite(expiryTime)) {
        return true;
      }

      return 1000 * expiryTime - Date.now() < 5000;
    } catch {
      return true;
    }
  }

  private decodeToken(): Record<string, unknown> | undefined {
    if (!this.token) {
      return undefined;
    }

    const base64Url = this.token.split('.')[1];
    if (!base64Url) {
      throw new Error('Token is invalid');
    }

    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join(''),
    );
    const payload: unknown = JSON.parse(jsonPayload);
    if (!isJwtPayload(payload)) {
      throw new Error('Token is invalid');
    }

    this.decodedToken = payload;
    return this.decodedToken;
  }
}
