import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { filter, firstValueFrom, map, tap } from 'rxjs';

import {
  FormBuilder,
  ReactiveFormsModule,
  Validators
} from '@angular/forms';
import { RouterLink } from '@angular/router';

import { ProfileStore } from '../data-access/profile.store';
import { AuthStore } from '../../auth/data-access/auth.store';
import { Role } from '../../../core/models';
import { MediaService, MediaUpload, UploadProgress } from '../../../core/media.service';

@Component({
  selector: 'jhub-profile-page',
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,

  template: `
    <main class="profile-page page-width">

      <div class="profile-heading">
        <div>
          <p class="eyebrow">INNOVATOR PROFILE</p>

          <h1>
            Your bio-data,
            <em>your story.</em>
          </h1>

          <p>
            Keep your information current so project and loan records stay accountable.
          </p>
        </div>

        <a class="btn btn-ghost arrow-link" routerLink="/app/settings">
          Settings ↗
        </a>
      </div>

      @if (profile.success()) {
        <div class="notice success" role="status">
          {{ profile.success() }}
        </div>
      }

      @if (profile.error()) {
        <div class="notice error" role="alert">
          {{ profile.error() }}
        </div>
      }

      <section class="profile-layout">

        <!-- PROFILE IMAGE -->
        <div class="avatar-card">

          @if (previewUrl()) {
            <img
              class="avatar-image"
              [src]="previewUrl()"
              alt="Profile picture"
            />
          } @else {
            <div class="avatar">
              {{ initials() }}
            </div>
          }

          <h2>
            {{ form.controls.fullName.value || 'Your name' }}
          </h2>

          <p>
            {{ form.controls.email.value }}
          </p>

          <label class="btn btn-secondary upload-button">
            {{ uploadingImage() ? 'Uploading ' + uploadProgress() + '%' : 'Change profile picture' }}

            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              [disabled]="uploadingImage()"
              (change)="upload($event)"
            />
          </label>

          <small>
            JPG, PNG, or WebP · automatically compressed · max 1MB
          </small>

          @if (imageMessage()) {
            <div
              class="image-message"
              [class.error]="imageError()"
              [class.success]="!imageError()"
              role="status"
            >
              {{ imageMessage() }}
            </div>
          }

        </div>

        <!-- PROFILE FORM -->
        <form
          class="profile-form"
          [formGroup]="form"
          (ngSubmit)="save()"
        >

          <div class="form-grid">

            <label>
              Full name

              <input formControlName="fullName">

              @if (invalid('fullName')) {
                <small>Full name is required.</small>
              }
            </label>

            <label>
              Official email

              <input
                type="email"
                formControlName="email"
              >

              @if (invalid('email')) {
                <small>Enter a valid email.</small>
              }
            </label>

            <label>
              Phone number

              <div class="phone-input">
                <span class="country-code">+254</span>
                <input
                  type="tel"
                  formControlName="phoneNumber"
                  placeholder="712345678"
                  maxlength="9"
                  inputmode="numeric"
                  autocomplete="tel-national"
                >
              </div>

              @if (invalid('phoneNumber')) {
                <small>
                  Enter a valid Kenyan phone number (e.g. 712345678). Do not include the leading 0.
                </small>
              }
            </label>

            <label>
              Identification / student number

              <input formControlName="identificationId">
            </label>

            <label>
              Department / track

              <input formControlName="department">
            </label>

            <label>
              Primary role

              <input formControlName="primaryRole">
            </label>

          </div>

          <label>
            Bio / skill summary

            <textarea
              rows="5"
              formControlName="bio"
              placeholder="Tell the JHUB community what you are working on."
            ></textarea>
          </label>

          <label>
            GitHub / portfolio URL

            <input
              type="url"
              formControlName="githubUrl"
              placeholder="https://"
            >
          </label>

          <div class="form-actions">

            <button
              type="button"
              class="btn btn-secondary"
              (click)="cancel()"
            >
              Cancel
            </button>

            <button
              type="submit"
              class="btn btn-primary"
              [disabled]="profile.saving()"
            >
              {{ profile.saving() ? 'Saving…' : 'Save profile' }}
              <span>→</span>
            </button>

          </div>

        </form>

      </section>

    </main>
  `,

  styles: [`
    :host {
      display: block;
      color: var(--text);
      font-family: var(--font);
      font-size: var(--fs-base);
      line-height: 1.55;
    }

    .profile-page {
      padding: var(--space-16) 0 var(--space-24);
    }

    .profile-heading {
      display: flex;
      justify-content: space-between;
      align-items: end;
      margin-bottom: var(--space-9);
    }

    .eyebrow {
      color: var(--green-700);
      font-size: var(--fs-xs);
      font-weight: 700;
      letter-spacing: 0.08em;
      margin: 0 0 var(--space-5);
    }

    .profile-heading h1 {
      color: var(--navy);
      font-family: var(--font);
      font-size: var(--fs-2xl);
      font-weight: 800;
      letter-spacing: -0.02em;
      line-height: 1.2;
      margin: 0;
    }

    .profile-heading h1 em {
      color: var(--green-700);
      font-style: normal;
    }

    .profile-heading p:last-child {
      color: var(--text-2);
      font-size: var(--fs-md);
    }

    .arrow-link {
      text-decoration: none;
    }

    .profile-layout {
      display: grid;
      grid-template-columns: 270px 1fr;
      gap: var(--space-5);
      align-items: start;
    }

    .avatar-card,
    .profile-form {
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--r-lg);
      padding: var(--space-6);
    }

    .avatar-card {
      text-align: center;
    }

    .avatar {
      width: 100px;
      height: 100px;
      display: grid;
      place-items: center;
      margin: 5px auto 18px;
      background: var(--navy-50);
      color: var(--navy);
      font-family: var(--font);
      font-size: var(--fs-2xl);
      font-weight: 700;
      border-radius: 50%;
    }

    .avatar-image {
      width: 100px;
      height: 100px;
      display: block;
      object-fit: cover;
      margin: 5px auto 18px;
      border-radius: 50%;
      border: 3px solid var(--navy-100);
    }

    .avatar-card h2 {
      color: var(--ink);
      font-size: var(--fs-lg);
      font-weight: 700;
      line-height: 1.3;
      margin: 0;
    }

    .avatar-card p {
      font-size: var(--fs-sm);
      color: var(--text-3);
      word-break: break-word;
    }

    .upload-button {
      display: inline-flex;
      width: 100%;
      align-items: center;
      justify-content: center;
      margin-top: 22px;
      cursor: pointer;
    }

    .upload-button:hover {
      border-color: var(--green);
      background: var(--green-50);
    }

    .upload-button input {
      display: none;
    }

    .avatar-card > small {
      display: block;
      color: var(--text-3);
      font-size: var(--fs-xs);
      margin-top: 10px;
      line-height: 1.5;
    }

    .image-message {
      margin-top: 12px;
      padding: 9px;
      font-size: var(--fs-sm);
      line-height: 1.4;
      text-align: left;
    }

    .image-message.error {
      color: var(--red-700);
      background: var(--red-50);
      border-left: 3px solid var(--red);
    }

    .image-message.success {
      color: var(--green-700);
      background: var(--green-50);
      border-left: 3px solid var(--green);
    }

    .profile-form {
      display: grid;
      gap: var(--space-5);
    }

    .form-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--space-5);
    }

    .profile-form label {
      display: block;
      color: var(--text);
      font-size: var(--fs-sm);
      font-weight: 600;
    }

    .profile-form input,
    .profile-form textarea {
      display: block;
      width: 100%;
      box-sizing: border-box;
      min-height: 40px;
      border: 1px solid var(--line-strong);
      border-radius: var(--r-md);
      margin-top: 7px;
      padding: 10px 12px;
      background: var(--surface);
      color: var(--ink);
      font: inherit;
      font-size: var(--fs-base);
      font-weight: 400;
      line-height: 1.5;
      resize: vertical;
    }

    .profile-form input:focus,
    .profile-form textarea:focus {
      border-color: var(--focus);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 16%, transparent);
      outline: none;
    }

    .phone-input {
      display: flex;
      align-items: stretch;
      margin-top: 7px;
    }

    .phone-input .country-code {
      display: flex;
      align-items: center;
      padding: 0 12px;
      border: 1px solid var(--line-strong);
      border-right: 0;
      border-radius: var(--r-md) 0 0 var(--r-md);
      background: var(--surface-2);
      color: var(--text-2);
      font-size: var(--fs-base);
    }

    .phone-input input {
      flex: 1;
      min-width: 0;
      margin-top: 0;
      border-radius: 0 var(--r-md) var(--r-md) 0;
    }

    .profile-form small {
      display: block;
      color: var(--red-700);
      margin-top: 5px;
      font-size: var(--fs-xs);
    }

    .form-actions {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      margin-top: 8px;
    }

    .notice {
      padding: 12px 15px;
      margin-bottom: 16px;
      font-size: var(--fs-sm);
      background: var(--surface);
    }

    .notice.success {
      border-left: 3px solid var(--green);
      color: var(--green-700);
    }

    .notice.error {
      border-left: 3px solid var(--red);
      color: var(--red-700);
    }

    @media (max-width: 760px) {

      .profile-page {
        padding-top: 45px;
      }

      .profile-heading {
        display: block;
      }

      .profile-heading .arrow-link {
        display: inline-flex;
        margin-top: 18px;
      }

      .profile-layout {
        grid-template-columns: 1fr;
      }

      .form-grid {
        grid-template-columns: 1fr;
      }

      .form-actions {
        justify-content: stretch;
      }

      .form-actions button {
        flex: 1;
        justify-content: center;
      }
    }
  `]
})
export class ProfilePageComponent {

  protected readonly profile = inject(ProfileStore);

  private readonly auth = inject(AuthStore);

  private readonly fb = inject(FormBuilder);
  private readonly media = inject(MediaService);

  protected readonly form = this.fb.nonNullable.group({

    fullName: [
      '',
      [
        Validators.required
      ]
    ],

    email: [
      {
        value: '',
        disabled: true
      },
      [
        Validators.required,
        Validators.email
      ]
    ],

    phoneNumber: [
      '',
      [
        Validators.required,
        Validators.pattern(/^[17]\d{8}$/)
      ]
    ],

    identificationId: [
      '',
      Validators.required
    ],

    department: [
      ''
    ],

    primaryRole: [
      {
        value: '',
        disabled: true
      }
    ],

    bio: [
      '',
      Validators.maxLength(500)
    ],

    githubUrl: [
      '',
      Validators.pattern(/^https?:\/\/.+/)
    ]
  });

  protected readonly previewUrl = signal<string | null>(null);

  protected readonly uploadingImage = signal(false);

  protected readonly uploadProgress = signal(0);

  protected readonly imageMessage = signal('');

  protected readonly imageError = signal(false);

  private readonly MAX_IMAGE_SIZE = 1_000_000;

  constructor() {

    const user = this.auth.user();

    if (user) {

      this.form.patchValue({
        fullName: user.fullName,
        email: user.email,
        phoneNumber: this.displayPhoneNumber(user.phoneNumber),
        identificationId: user.identificationId,
        department: user.department ?? '',
        primaryRole:
          user.role === Role.ADMIN
            ? 'Administrator'
            : 'Innovator',
        bio: user.bio ?? '',
        githubUrl: user.githubUrl ?? ''
      });

      if (user.avatarUrl) {
        this.previewUrl.set(user.avatarUrl);
      }
    }
  }

  protected invalid(field: string): boolean {

    const control =
      this.form.controls[
        field as keyof typeof this.form.controls
      ];

    return control.invalid &&
      (control.dirty || control.touched);
  }

  protected initials(): string {

    return (
      this.form.controls.fullName.value ||
      'JH'
    )
      .split(' ')
      .map(part => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
  }

  protected cancel(): void {

    const current = this.auth.user();

    if (!current) {
      return;
    }

    this.form.reset({
      fullName: current.fullName,
      email: current.email,
      phoneNumber: this.displayPhoneNumber(
        current.phoneNumber
      ),
      identificationId: current.identificationId,
      department: current.department ?? '',
      primaryRole:
        current.role === Role.ADMIN
          ? 'Administrator'
          : 'Innovator',
      bio: current.bio ?? '',
      githubUrl: current.githubUrl ?? ''
    });

    this.profile.clearMessage();

    this.imageMessage.set('');
    this.imageError.set(false);
  }

  protected save(): void {

    this.form.markAllAsTouched();

    if (this.form.invalid) {
      return;
    }

    const current = this.auth.user();

    if (!current) {
      return;
    }

    this.profile.beginSave();

    const phoneNumber =
      this.normalisePhoneNumber(
        this.form.controls.phoneNumber.value
      );

    this.profile.save(
      {
        ...current,

        fullName:
          this.form.controls.fullName.value,

        phoneNumber,

        identificationId:
          this.form.controls.identificationId.value,

        department:
          this.form.controls.department.value || '',

        bio:
          this.form.controls.bio.value || undefined,

        githubUrl:
          this.form.controls.githubUrl.value || undefined
      },

      user => this.auth.updateUser(user)
    );
  }

  /**
   * Handle profile image.
   *
   * The user can select a large phone image.
   *
   * We resize/compress it automatically.
   */
  protected async upload(event: Event): Promise<void> {

    const input =
      event.target as HTMLInputElement;

    const file =
      input.files?.[0];

    if (!file) {
      return;
    }

    this.imageMessage.set('');
    this.imageError.set(false);

    if (
      file.type !== 'image/jpeg' &&
      file.type !== 'image/png' &&
      file.type !== 'image/webp'
    ) {

      this.setImageError(
        'Please select a JPG, PNG, or WebP image.'
      );

      input.value = '';

      return;
    }

    this.uploadingImage.set(true);

    try {

      /*
       * If already below 1MB, use it directly.
       */
      if (file.size <= this.MAX_IMAGE_SIZE) {

        await this.processImage(file);

        return;
      }

      /*
       * Large image:
       * resize + compress.
       */
      const compressed =
        await this.compressImage(file);

      if (
        compressed.size >
        this.MAX_IMAGE_SIZE
      ) {

        this.setImageError(
          'The image could not be compressed below 1MB. Please choose a smaller image.'
        );

        return;
      }

      await this.processImage(compressed);

    } catch (error) {

      this.setImageError(
        this.imageUploadError(error)
      );

    } finally {

      this.uploadingImage.set(false);
      this.uploadProgress.set(0);

      /*
       * Allow selecting the same file again.
       */
      input.value = '';
    }
  }

  /**
   * Compress and resize image.
   */
  private async compressImage(
    file: File
  ): Promise<File> {

    const image =
      await this.loadImage(file);

    /*
     * Maximum profile image dimensions.
     *
     * 1200x1200 is more than enough
     * for a profile picture.
     */
    const MAX_WIDTH = 1200;
    const MAX_HEIGHT = 1200;

    let width = image.width;
    let height = image.height;

    if (
      width > MAX_WIDTH ||
      height > MAX_HEIGHT
    ) {

      const ratio =
        Math.min(
          MAX_WIDTH / width,
          MAX_HEIGHT / height
        );

      width =
        Math.round(width * ratio);

      height =
        Math.round(height * ratio);
    }

    const canvas =
      document.createElement('canvas');

    canvas.width = width;
    canvas.height = height;

    const context =
      canvas.getContext('2d');

    if (!context) {
      throw new Error(
        'Could not create image canvas.'
      );
    }

    /*
     * White background prevents transparent
     * PNGs from becoming black when converted
     * to JPEG.
     */
    context.fillStyle = '#ffffff';

    context.fillRect(
      0,
      0,
      width,
      height
    );

    context.drawImage(
      image,
      0,
      0,
      width,
      height
    );

    /*
     * Start at 80% quality.
     */
    let quality = 0.8;

    let blob =
      await this.canvasToBlob(
        canvas,
        quality
      );

    /*
     * Continue reducing quality until
     * the file is <= 1MB.
     */
    while (
      blob.size > this.MAX_IMAGE_SIZE &&
      quality > 0.3
    ) {

      quality -= 0.1;

      blob =
        await this.canvasToBlob(
          canvas,
          quality
        );
    }

    /*
     * If quality alone wasn't enough,
     * progressively resize the canvas.
     */
    while (
      blob.size > this.MAX_IMAGE_SIZE &&
      width > 400
    ) {

      width =
        Math.round(width * 0.8);

      height =
        Math.round(height * 0.8);

      canvas.width = width;
      canvas.height = height;

      context.fillStyle = '#ffffff';

      context.fillRect(
        0,
        0,
        width,
        height
      );

      context.drawImage(
        image,
        0,
        0,
        width,
        height
      );

      quality = 0.7;

      blob =
        await this.canvasToBlob(
          canvas,
          quality
        );
    }

    return new File(
      [blob],
      this.changeExtension(
        file.name,
        'jpg'
      ),
      {
        type: 'image/jpeg',
        lastModified: Date.now()
      }
    );
  }

  /**
   * Convert canvas to JPEG blob.
   */
  private canvasToBlob(
    canvas: HTMLCanvasElement,
    quality: number
  ): Promise<Blob> {

    return new Promise(
      (resolve, reject) => {

        canvas.toBlob(
          blob => {

            if (blob) {
              resolve(blob);
            } else {
              reject(
                new Error(
                  'Image compression failed.'
                )
              );
            }
          },
          'image/jpeg',
          quality
        );
      }
    );
  }

  /**
   * Load image into browser memory.
   */
  private loadImage(
    file: File
  ): Promise<HTMLImageElement> {

    return new Promise(
      (resolve, reject) => {

        const url =
          URL.createObjectURL(file);

        const image =
          new Image();

        image.onload = () => {

          URL.revokeObjectURL(url);

          resolve(image);
        };

        image.onerror = () => {

          URL.revokeObjectURL(url);

          reject(
            new Error(
              'Could not read image.'
            )
          );
        };

        image.src = url;
      }
    );
  }

  private async processImage(
    file: File
  ): Promise<void> {

    if (
      file.size >
      this.MAX_IMAGE_SIZE
    ) {

      this.setImageError(
        'Image must be smaller than 1MB.'
      );

      return;
    }

    const previousPreview = this.previewUrl();
    const localPreview = URL.createObjectURL(file);
    this.previewUrl.set(localPreview);
    this.imageMessage.set(`Uploading image · ${this.formatBytes(file.size)}`);
    this.imageError.set(false);

    try {
      const result = await firstValueFrom(
        this.media.upload(file, 'profile').pipe(
          tap((update: UploadProgress) => this.uploadProgress.set(update.percent)),
          filter((update): update is UploadProgress & { result: MediaUpload } => update.result !== undefined),
          map(update => update.result)
        )
      );
      if (!result.user) {
        throw new Error('The server did not return the updated profile.');
      }

      this.auth.updateUser(result.user);
      this.previewUrl.set(result.url);
      URL.revokeObjectURL(localPreview);
      this.imageMessage.set('Profile picture uploaded successfully.');
    } catch (error) {
      URL.revokeObjectURL(localPreview);
      this.previewUrl.set(previousPreview);
      throw error;
    }
  }

  private imageUploadError(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 0) return 'Could not reach the server. Check that the backend is running and try again.';
      if (typeof error.error?.message === 'string') return error.error.message;
      if (error.status === 401) return 'Your session has expired. Sign in again and retry the upload.';
      return 'The image upload failed. Please try again.';
    }
    return error instanceof Error ? error.message : 'Unable to process this image. Please try another image.';
  }

  private setImageError(
    message: string
  ): void {

    this.imageMessage.set(message);
    this.imageError.set(true);
  }

  private formatBytes(
    bytes: number
  ): string {

    if (bytes < 1024) {
      return `${bytes} B`;
    }

    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(0)} KB`;
    }

    return `${(
      bytes /
      (1024 * 1024)
    ).toFixed(2)} MB`;
  }

  private changeExtension(
    filename: string,
    extension: string
  ): string {

    const dot =
      filename.lastIndexOf('.');

    const base =
      dot > 0
        ? filename.substring(0, dot)
        : filename;

    return `${base}.${extension}`;
  }

  private displayPhoneNumber(
    phone: string
  ): string {

    if (!phone) {
      return '';
    }

    if (phone.startsWith('+254')) {
      return phone.substring(4);
    }

    if (phone.startsWith('254')) {
      return phone.substring(3);
    }

    if (phone.startsWith('0')) {
      return phone.substring(1);
    }

    return phone;
  }

  private normalisePhoneNumber(
    phone: string
  ): string {
    return `+254${phone}`;
  }
}