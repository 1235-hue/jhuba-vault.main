import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpEvent, HttpParams } from '@angular/common/http';
import { InjectionToken } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs';
import { Asset, AssetCategory, AssetRequest, AuditLog, SupportCategory, SupportPriority, SupportProject, SupportRequest, SupportStatus, TeamMember, User } from './models';

const API_URL = '/api';
export const API_BASE_URL = new InjectionToken<string>('API_BASE_URL', {
  providedIn: 'root',
  factory: () => '/api'
});
interface ApiResponse<T> { success: boolean; data: T; }
export interface AssetImportRow {
  rowNumber: number;
  item: string;
  description: string;
  quantityRaw: string;
  categoryRaw: string;
  quantity: number | null;
  category: AssetCategory | null;
  assetTag: string;
  warnings: string[];
  errors: string[];
  excluded: boolean;
  warningsApproved: boolean;
}
export interface AssetImportPreview {
  fileName: string;
  sheetName: string;
  previewToken: string;
  totalPopulatedRows: number;
  validRowsReady: number;
  rowsRequiringCorrection: number;
  rowsWithWarnings: number;
  duplicatesOrPotentialDuplicates: number;
  missingQuantities: number;
  missingDescriptions: number;
  categoryMappings: Record<string, number>;
  rows: AssetImportRow[];
}
export interface AssetImportResult {
  imported: number;
  skipped: number;
  alreadyImported?: number;
  failed: number;
  failedRows: Array<{ rowNumber?: number; errors: string[] }>;
}
export interface AuthCredentials { email: string; password: string; }
export interface RegistrationData extends AuthCredentials { fullName: string; phoneNumber: string; identificationId: string; department?: string; }
export interface AuthResponse { user: User; token: string; }
export interface AdminRequestPage { items: AssetRequest[]; page: number; limit: number; total: number; totalPages: number; }

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = inject(API_BASE_URL);
  login(credentials: AuthCredentials): Observable<AuthResponse> { return this.http.post<ApiResponse<AuthResponse>>(`${this.apiUrl}/auth/login`, credentials).pipe(map(response => response.data)); }
  register(data: RegistrationData): Observable<AuthResponse> { return this.http.post<ApiResponse<AuthResponse>>(`${this.apiUrl}/auth/register`, data).pipe(map(response => response.data)); }
  me(): Observable<User> { return this.http.get<ApiResponse<User>>(`${this.apiUrl}/auth/me`).pipe(map(response => response.data)); }
}

@Injectable({ providedIn: 'root' })
export class AssetService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = inject(API_BASE_URL);
  previewImport(file: File): Observable<HttpEvent<ApiResponse<AssetImportPreview>>> {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<ApiResponse<AssetImportPreview>>(`${this.apiUrl}/assets/import/preview`, form, { observe: 'events', reportProgress: true });
  }
  confirmImport(file: File, confirmation: { previewToken: string; approveZeroPrice: boolean; rows: Array<{ rowNumber: number; name: string; description: string; quantity: number; category: AssetCategory; price: number; warningsApproved: boolean }> }): Observable<HttpEvent<ApiResponse<AssetImportResult>>> {
    const form = new FormData();
    form.append('file', file);
    form.append('confirmation', JSON.stringify(confirmation));
    return this.http.post<ApiResponse<AssetImportResult>>(`${this.apiUrl}/assets/import/confirm`, form, { observe: 'events', reportProgress: true });
  }
  list(filters?: { search?: string; category?: AssetCategory; availability?: string }): Observable<Asset[]> {
    let params = new HttpParams();
    if (filters?.search) params = params.set('search', filters.search);
    if (filters?.category) params = params.set('category', filters.category);
    if (filters?.availability) params = params.set('availability', filters.availability);
    return this.http.get<ApiResponse<Asset[]>>(`${this.apiUrl}/assets`, { params }).pipe(map(response => response.data));
  }
  getById(id: string): Observable<Asset> { return this.http.get<ApiResponse<Asset>>(`${this.apiUrl}/assets/${id}`).pipe(map(response => response.data)); }
  create(asset: Omit<Asset, 'id' | 'createdAt' | 'updatedAt' | 'imagePublicId'>): Observable<Asset> { return this.http.post<ApiResponse<Asset>>(`${this.apiUrl}/assets`, asset).pipe(map(response => response.data)); }
  update(id: string, asset: Partial<Omit<Asset, 'id' | 'createdAt' | 'updatedAt' | 'imagePublicId'>>): Observable<Asset> { return this.http.patch<ApiResponse<Asset>>(`${this.apiUrl}/assets/${id}`, asset).pipe(map(response => response.data)); }
  remove(id: string): Observable<void> { return this.http.delete<void>(`${this.apiUrl}/assets/${id}`); }
}

@Injectable({ providedIn: 'root' })
export class RequestService {
  private readonly http = inject(HttpClient);
  listMine(): Observable<AssetRequest[]> { return this.http.get<ApiResponse<{ items: AssetRequest[] }>>(`${API_URL}/requests`).pipe(map(response => response.data.items)); }
  getById(id: string): Observable<AssetRequest> { return this.http.get<ApiResponse<AssetRequest>>(`${API_URL}/requests/${id}`).pipe(map(response => response.data)); }
  create(request: { projectName: string; projectAbstract: string; loanDays: number; startDate: string; items: Array<{ assetId: string; quantity: number }>; teamMembers: Array<Omit<TeamMember, 'id' | 'requestId' | 'name' | 'role'>> }): Observable<AssetRequest> { return this.http.post<ApiResponse<AssetRequest>>(`${API_URL}/requests`, request).pipe(map(response => response.data)); }
  update(id: string, request: Partial<AssetRequest>): Observable<AssetRequest> { return this.http.patch<ApiResponse<AssetRequest>>(`${API_URL}/requests/${id}`, request).pipe(map(response => response.data)); }
  approve(id: string): Observable<AssetRequest> { return this.http.patch<ApiResponse<AssetRequest>>(`${API_URL}/admin/requests/${id}/approve`, {}).pipe(map(response => response.data)); }
  reject(id: string, rejectionReason: string): Observable<AssetRequest> { return this.http.patch<ApiResponse<AssetRequest>>(`${API_URL}/admin/requests/${id}/reject`, { rejectionReason }).pipe(map(response => response.data)); }
  checkout(id: string): Observable<AssetRequest> { return this.http.patch<ApiResponse<AssetRequest>>(`${API_URL}/admin/requests/${id}/checkout`, {}).pipe(map(response => response.data)); }
  returnAsset(id: string): Observable<AssetRequest> { return this.http.patch<ApiResponse<AssetRequest>>(`${API_URL}/admin/requests/${id}/return`, {}).pipe(map(response => response.data)); }
  listAdmin(filters?: { search?: string; status?: string }): Observable<AssetRequest[]> { return this.listAdminPage(filters).pipe(map(response => response.items)); }
  listAdminPage(filters?: { search?: string; status?: string; page?: number; limit?: number }): Observable<AdminRequestPage> {
    let params = new HttpParams();
    if (filters?.search) params = params.set('search', filters.search);
    if (filters?.status) params = params.set('status', filters.status);
    if (filters?.page) params = params.set('page', filters.page);
    if (filters?.limit) params = params.set('limit', filters.limit);
    return this.http.get<ApiResponse<AdminRequestPage>>(`${API_URL}/admin/requests`, { params }).pipe(map(response => response.data));
  }
}

@Injectable({ providedIn: 'root' })
export class SupportService {
  private readonly http = inject(HttpClient);
  listProjects(): Observable<SupportProject[]> { return this.http.get<ApiResponse<SupportProject[]>>(`${API_URL}/support/projects`).pipe(map(response => response.data)); }
  createProject(name: string): Observable<SupportProject> { return this.http.post<ApiResponse<SupportProject>>(`${API_URL}/support/projects`, { name }).pipe(map(response => response.data)); }
  listMine(): Observable<SupportRequest[]> { return this.http.get<ApiResponse<SupportRequest[]>>(`${API_URL}/support/requests`).pipe(map(response => response.data)); }
  listAdmin(filters?: { status?: SupportStatus; category?: SupportCategory; search?: string }): Observable<SupportRequest[]> {
    let params = new HttpParams();
    if (filters?.status) params = params.set('status', filters.status);
    if (filters?.category) params = params.set('category', filters.category);
    if (filters?.search) params = params.set('search', filters.search);
    return this.http.get<ApiResponse<SupportRequest[]>>(`${API_URL}/admin/support/requests`, { params }).pipe(map(response => response.data));
  }
  get(id: string): Observable<SupportRequest> { return this.http.get<ApiResponse<SupportRequest>>(`${API_URL}/support/requests/${id}`).pipe(map(response => response.data)); }
  create(input: { category: SupportCategory; priority?: SupportPriority; title: string; description: string; projectId: string; details?: Record<string, string> }): Observable<SupportRequest> { return this.http.post<ApiResponse<SupportRequest>>(`${API_URL}/support/requests`, input).pipe(map(response => response.data)); }
  reply(id: string, message: string, internalOnly = false): Observable<SupportRequest> { return this.http.post<ApiResponse<SupportRequest>>(`${API_URL}/support/requests/${id}/replies`, { message, internalOnly }).pipe(map(response => response.data)); }
  updateStatus(id: string, input: { status: SupportStatus; declineReason?: string; deferReason?: string; deliverySummary?: string; actualOutcome?: string }): Observable<SupportRequest> { return this.http.patch<ApiResponse<SupportRequest>>(`${API_URL}/admin/support/requests/${id}/status`, input).pipe(map(response => response.data)); }
}

@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = inject(API_BASE_URL);
  getMine(): Observable<User> { return this.http.get<ApiResponse<User>>(`${this.apiUrl}/users/me`).pipe(map(response => response.data)); }
  updateMine(profile: Partial<User>): Observable<User> { return this.http.patch<ApiResponse<User>>(`${this.apiUrl}/users/me`, profile).pipe(map(response => response.data)); }
}

@Injectable({ providedIn: 'root' })
export class AdminService {
  private readonly http = inject(HttpClient);
  dashboard(): Observable<AdminDashboard> { return this.http.get<ApiResponse<AdminDashboard>>(`${API_URL}/admin/dashboard`).pipe(map(response => response.data)); }
  users(): Observable<User[]> { return this.http.get<ApiResponse<User[]>>(`${API_URL}/admin/users`).pipe(map(response => response.data)); }
  inventory(): Observable<Asset[]> { return this.http.get<ApiResponse<Asset[]>>(`${API_URL}/admin/inventory`).pipe(map(response => response.data)); }
  auditLog(): Observable<AuditLog[]> { return this.http.get<ApiResponse<AuditLog[]>>(`${API_URL}/admin/audit`).pipe(map(response => response.data)); }
}

export interface AdminDashboard { totalAssets: number; availableInventory: number; pendingRequests: number; approvedRequests: number; checkedOutRequests: number; returnedRequests: number; overdueRequests: number; users: number; }
