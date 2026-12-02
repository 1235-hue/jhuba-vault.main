import { isPlatformBrowser } from '@angular/common';
import { HttpInterceptorFn } from '@angular/common/http';
import { inject, PLATFORM_ID } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { API_BASE_URL } from './api.service';

export const authInterceptor: HttpInterceptorFn = (request, next) => {
  const isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  const apiBaseUrl = inject(API_BASE_URL);
  const isApiRequest = request.url === '/api' || request.url.startsWith('/api/');
  const url = !isBrowser && isApiRequest
    ? `${apiBaseUrl}${request.url.slice('/api'.length)}`
    : request.url;
  const requestWithUrl = url === request.url ? request : request.clone({ url });
  const token = isBrowser ? localStorage.getItem('jhub_access_token') : null;

  if (!token) {
    return next(requestWithUrl);
  }

  const authenticatedRequest = requestWithUrl.clone({
    setHeaders: { Authorization: 'Bearer ' + token }
  });

  return next(authenticatedRequest).pipe(
    catchError(error => {
      return throwError(() => error);
    })
  );
};
