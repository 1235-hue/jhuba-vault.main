import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Asset, AssetCategory } from '../../../core/models';
import { AssetStore } from '../data-access/asset.store';
import { RequestStore } from '../../requests/data-access/request.store';
import { AssetImageComponent } from '../../../shared/ui/asset-image.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { CATEGORY_META, CATEGORY_ORDER, categoryAccent, categoryLabel, categoryShort, stockTone } from '../../../shared/ui/format';

@Component({ selector: 'jhub-catalogue-page', standalone: true, imports: [FormsModule, RouterLink, AssetImageComponent], changeDetection: ChangeDetectionStrategy.OnPush, template: `
<main class="catalogue-page page-width"><div class="catalogue-intro"><div><p class="eyebrow">PUBLIC CATALOGUE</p><h1>Tools for the <em>work ahead.</em></h1><p>Explore the physical assets available to JHUB Africa innovators.</p></div><label class="search-box"><span>⌕</span><input [ngModel]="assets.search()" (ngModelChange)="assets.setSearch($event)" aria-label="Search assets" placeholder="Search name, tag or specification"></label></div>
<div class="filter-row"><button [class.filter-active]="assets.category() === 'ALL'" (click)="assets.setCategory('ALL')">All assets</button>@for (category of categories; track category) {<button [class.filter-active]="assets.category() === category" (click)="assets.setCategory(category)">{{ label(category) }}</button>}<button [class.filter-active]="assets.availability() === 'IN_STOCK'" (click)="assets.setAvailability('IN_STOCK')">In stock</button><button [class.filter-active]="assets.availability() === 'CHECKED_OUT'" (click)="assets.setAvailability('CHECKED_OUT')">Checked out</button><button (click)="assets.clearFilters()">Clear filters</button></div>
@if (assets.loading()) {<div class="state-box">Loading assets…</div>} @else if (assets.error()) {<div class="state-box error" role="alert">{{ assets.error() }}</div>} @else if (!assets.filteredAssets().length) {<div class="state-box"><strong>No assets found.</strong><span>Try clearing a filter or searching for another asset.</span><button class="secondary-button" (click)="assets.clearFilters()">Clear filters</button></div>} @else {<div class="asset-grid">@for (asset of assets.filteredAssets(); track asset.id) {<article class="asset-card"><div class="asset-visual" [style.--accent]="accent(asset.category)"><jhub-asset-image [url]="asset.imageUrl" [alt]="asset.name"></jhub-asset-image><small>{{ label(asset.category) }}</small></div><div class="asset-info"><p class="asset-tag">{{ asset.assetTag }}</p><h3>{{ asset.name }}</h3><p class="asset-description">{{ asset.description }}</p><div class="asset-meta"><span class="stock" [class.unavailable]="asset.availableQty === 0" [class.low-stock]="asset.availableQty > 0 && asset.availableQty <= 2" [class.high-stock]="asset.availableQty > 2"><i></i>{{ asset.availableQty ? asset.availableQty + ' available' : 'Checked out' }}</span><span>{{ asset.totalQuantity }} total</span></div><div class="asset-actions"><a class="asset-link" [routerLink]="['/assets', asset.id]">View details <span>↗</span></a><button class="request-button" [disabled]="asset.availableQty === 0" (click)="request.addAsset(asset)">{{ asset.availableQty ? 'Add to request' : 'Unavailable' }}</button></div></div></article>}</div>}
@if (request.hasItems()) {<aside class="request-drawer" aria-label="Asset request basket"><div class="basket-heading"><div><p class="eyebrow">REQUEST BASKET</p><h2>{{ request.itemCount() }} component{{ request.itemCount() === 1 ? '' : 's' }} selected</h2></div><span class="basket-count" aria-live="polite" [attr.aria-label]="request.itemCount() + ' items in request basket'">{{ request.itemCount() }}</span></div><div class="drawer-items">@for (item of request.draft().items; track item.assetId) {<div><span>{{ item.asset.name }}</span><strong>{{ item.quantity }}</strong><button aria-label="Remove asset" (click)="request.removeAsset(item.assetId)">×</button></div>}</div><a class="primary-button" routerLink="/app/requests/new">Continue to request <span>→</span></a></aside>}</main>`,
styleUrl: './catalogue-page.component.css'
})
export class CataloguePageComponent {
  protected readonly assets = inject(AssetStore);
  protected readonly request = inject(RequestStore);
  protected readonly categories = CATEGORY_ORDER;
  protected readonly meta = CATEGORY_META;
  protected readonly categoryShort = categoryShort;
  protected readonly stockTone = stockTone;
  protected readonly label = categoryLabel;
  protected readonly accent = categoryAccent;
  protected readonly skeletons = [1, 2, 3, 4, 5, 6];

  constructor() {
    this.assets.load();
    inject(ActivatedRoute).queryParamMap.pipe(takeUntilDestroyed()).subscribe(params => {
      const category = params.get('category');
      if (category && (Object.values(AssetCategory) as string[]).includes(category)) {
        this.assets.setCategory(category as AssetCategory);
      }
    });
  }

  protected countIn(category: AssetCategory): number {
    return this.assets.assets().filter(asset => asset.category === category).length;
  }

  protected inRequest(assetId: string): number {
    return this.request.draft().items.find(item => item.assetId === assetId)?.quantity ?? 0;
  }

  protected add(asset: Asset): void {
    this.request.addAsset(asset);
  }

  protected change(asset: Asset, delta: number): void {
    const next = this.inRequest(asset.id) + delta;
    if (next <= 0) this.request.removeAsset(asset.id);
    else this.request.setQuantity(asset.id, next);
  }

  protected hasFilters(): boolean {
    return !!this.assets.search() || this.assets.category() !== 'ALL' || this.assets.availability() !== 'ALL';
  }
}
