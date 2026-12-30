import { AuthGuard } from '@ghostfolio/client/core/auth.guard';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { requiredTestValue } from '@ghostfolio/client/testing/required-test-value';
import { publicRoutes } from '@ghostfolio/common/routes/routes';
import { GfPageTabsComponent } from '@ghostfolio/ui/page-tabs';
import { DataService } from '@ghostfolio/ui/services';

import { Component, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { IonIcon } from '@ionic/angular/standalone';
import { DeviceDetectorService } from 'ngx-device-detector';
import { of } from 'rxjs';

import { AboutPageComponent } from '../about-page.component';
import { routes } from '../about-page.routes';
import { GfGhostfolioNgPageComponent } from './ghostfolio-ng-page.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('ionicons/icons', () => ({
  bookOutline: 'book-outline',
  documentTextOutline: 'document-text-outline',
  happyOutline: 'happy-outline',
  informationCircleOutline: 'information-circle-outline',
  openOutline: 'open-outline',
  ribbonOutline: 'ribbon-outline',
  shieldCheckmarkOutline: 'shield-checkmark-outline',
  sparklesOutline: 'sparkles-outline'
}));

@Component({ template: '<p data-testid="unavailable">Unavailable</p>' })
class UnavailableComponent {}

const guideRoute = requiredTestValue(
  requiredTestValue(routes[0].children).find(
    ({ path }) => path === publicRoutes.about.subRoutes.ghostfolioNg.path
  )
);
const chapterIds = [
  'team',
  'cash-management',
  'broker-import',
  'tax-management',
  'pnl-calendar',
  'portfolio-targets',
  'financial-returns',
  'market-sentiment',
  'other-improvements'
];

describe('Ghostfolio-NG guide', () => {
  let isGhostfolioNg: unknown;
  let deviceType: string;

  beforeEach(async () => {
    isGhostfolioNg = true;
    deviceType = 'desktop';
    await TestBed.configureTestingModule({
      imports: [AboutPageComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([
          {
            path: 'about',
            children: [
              guideRoute,
              { path: '**', component: UnavailableComponent }
            ]
          }
        ]),
        {
          provide: DataService,
          useValue: {
            fetchInfo: () => ({ isGhostfolioNg, globalPermissions: [] })
          }
        },
        { provide: UserService, useValue: { stateChanged: of(null) } },
        {
          provide: DeviceDetectorService,
          useValue: { getDeviceInfo: () => ({ deviceType }) }
        }
      ]
    })
      .overrideComponent(GfPageTabsComponent, {
        remove: { imports: [IonIcon] },
        add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] }
      })
      .compileComponents();
  });

  async function renderGuide() {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(
      '/about/ghostfolio-ng',
      GfGhostfolioNgPageComponent
    );
    return { harness, page: requiredTestValue(harness.routeNativeElement) };
  }

  it('retains the parent authentication convention and uses an NG-only route gate', () => {
    expect(routes[0].canActivate).toContain(AuthGuard);
    expect(guideRoute.canMatch).toHaveLength(1);
    expect(guideRoute.title).toBe('Ghostfolio-NG');
  });

  it.each([false, undefined, null, 'true'])(
    'blocks direct navigation for flag %s',
    async (flag) => {
      isGhostfolioNg = flag;
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl('/about/ghostfolio-ng', UnavailableComponent);
      expect(
        requiredTestValue(harness.routeNativeElement).querySelector('img')
      ).toBeNull();
      expect(
        requiredTestValue(harness.routeNativeElement).textContent
      ).toContain('Unavailable');
    }
  );

  it('renders all nine complete chapters in the required order', async () => {
    const { page } = await renderGuide();
    const sections = Array.from(page.querySelectorAll('section'));
    expect(sections.map(({ id }) => id)).toEqual(chapterIds);
    expect(requiredTestValue(page.querySelector('h1')).textContent).toBe(
      'Ghostfolio-NG'
    );
    for (const section of sections) {
      expect(section.querySelectorAll('p, li').length).toBeGreaterThanOrEqual(
        4
      );
      expect(
        page.querySelector('#' + section.getAttribute('aria-labelledby'))
      ).not.toBeNull();
      expect(section.getAttribute('tabindex')).toBe('-1');
    }
    expect(page.textContent).not.toMatch(/TODO|Coming soon|placeholder/i);
  });

  it('keeps chapter links on the guide route and scrolls chapter targets', async () => {
    const { page, harness } = await renderGuide();

    const links = Array.from(
      page.querySelectorAll<HTMLAnchorElement>('a[fragment]')
    );

    expect(links).toHaveLength(18);

    for (const link of links) {
      expect(link.pathname).toBe('/about/ghostfolio-ng');
      expect(page.querySelector(link.hash)).not.toBeNull();
    }

    const cashTarget = requiredTestValue(
      page.querySelector<HTMLElement>('#cash-management')
    );
    const cashScroll = jest.fn();
    cashTarget.scrollIntoView = cashScroll;

    requiredTestValue(
      page.querySelector<HTMLAnchorElement>('nav a[fragment="cash-management"]')
    ).click();

    await harness.fixture.whenStable();

    expect(cashScroll).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'start'
    });

    const chaptersTarget = requiredTestValue(
      page.querySelector<HTMLElement>('#chapters')
    );
    const chaptersScroll = jest.fn();
    chaptersTarget.scrollIntoView = chaptersScroll;

    requiredTestValue(
      page.querySelector<HTMLAnchorElement>('section > a[fragment="chapters"]')
    ).click();

    await harness.fixture.whenStable();

    expect(chaptersScroll).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'start'
    });

    const ids = Array.from(page.querySelectorAll('[id]')).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('uses the approved responsive team image and identifies both AI assistants', async () => {
    const { page } = await renderGuide();
    const image = requiredTestValue(page.querySelector('img'));
    expect(image.getAttribute('src')).toBe(
      '../assets/images/ghostfolio-ng-team.webp'
    );
    expect(image.width).toBe(1535);
    expect(image.height).toBe(1024);
    expect(image.classList.contains('img-fluid')).toBe(true);
    expect(image.getAttribute('loading')).toBe('lazy');
    expect(image.alt).toContain('PJ on his shirt');
    expect(image.alt).toContain('AI assistants');
    expect(page.textContent).toContain('not human contributors');
    expect(page.querySelectorAll('.chapter-index a')).toHaveLength(9);
  });

  it('contains verified attribution and broker documentation links with safe new-tab attributes', async () => {
    const { page } = await renderGuide();
    const links = Array.from(
      page.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')
    );
    expect(links.map((link) => link.href)).toEqual([
      'https://github.com/ghostfolio/ghostfolio',
      'https://github.com/piggei/ghostfolio',
      'https://github.com/ghostfolio/ghostfolio/pull/8491',
      'https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-directa-import.md',
      'https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-questrade-import.md',
      'https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-ibkr-flex-import.md',
      'https://feargreedflow.com/data',
      'https://github.com/ghostfolio/ghostfolio/pull/8693'
    ]);
    for (const link of links) expect(link.rel).toContain('noopener');
  });

  it('explains cash import, tax and return limitations rather than promising unsupported behavior', async () => {
    const { page } = await renderGuide();
    expect(requiredTestValue(page.querySelector('pre')).textContent).toContain(
      '2026-10-03;RECONCILIATION;880;EUR;0;3;balance-1'
    );
    expect(page.textContent).toContain(
      'no separate source-fee or destination-fee fields'
    );
    const calendar = requiredTestValue(
      page.querySelector('#pnl-calendar')
    ).textContent.replace(/\s+/g, ' ');
    expect(calendar).toContain('ROI, ROAI, TWR or MWR');
    expect(calendar).toContain(
      'does not replace an unavailable full-period return'
    );
    expect(calendar).toContain(
      'without aggregating or changing the financial values'
    );
    expect(calendar).not.toContain('only when ROAI is selected');
    expect(page.textContent).toContain(
      'not a substitute for professional tax advice'
    );
    expect(page.textContent).toContain('no explicit tax adjustment');
    expect(
      requiredTestValue(
        page.querySelector('#tax-management')
      ).textContent.replace(/\s+/g, ' ')
    ).toContain(
      'Changing Tax to 20 updates the same linked movement to 80 EUR'
    );
    expect(page.textContent).toContain('annualized MWR');
  });

  it('documents the Directa path, explicit choices and unresolved cases', async () => {
    const { page } = await renderGuide();
    const chapter = requiredTestValue(
      page.querySelector('#broker-import')
    ).textContent.replace(/\s+/g, ' ');
    for (const text of [
      'three-dot menu next to Import Data',
      'UTF-8 CSV with semicolon separators and twelve columns',
      'unique verified instrument listing',
      'choose and confirm one',
      'remains unresolved and blocks',
      'Nothing is saved until your final confirmation',
      'never creates an opening balance',
      'booking cash on the operation date',
      'require manual reconciliation',
      'or saves none of them',
      'reduced accounting scope',
      'Proposed upstream in PR #8491'
    ])
      expect(chapter).toContain(text);
    const target = requiredTestValue(
      page.querySelector<HTMLElement>('#broker-import')
    );
    target.scrollIntoView = jest.fn();
    requiredTestValue(
      page.querySelector<HTMLAnchorElement>('nav a[fragment="broker-import"]')
    ).click();
    await Promise.resolve();
    expect(target.scrollIntoView).toHaveBeenCalled();
  });

  it('distinguishes supported broker imports from experimental previews', async () => {
    const { page } = await renderGuide();
    const chapter = requiredTestValue(page.querySelector('#broker-import'));
    const headings = Array.from(chapter.querySelectorAll('h3')).map((heading) =>
      heading.textContent.trim()
    );

    expect(headings).toEqual([
      'Directa — Full support',
      'Questrade — Full CSV Import',
      'Interactive Brokers — Experimental Preview'
    ]);

    const content = chapter.textContent.replace(/\s+/g, ' ');

    for (const text of [
      'CAD or USD',
      'same currency',
      'validated buy and sell transactions',
      'persisted atomically',
      'explicitly confirm a negative balance',
      'Preview only: financial transactions cannot be imported or persisted',
      'Complete real-world report qualification remains pending'
    ]) {
      expect(content).toContain(text);
    }
  });

  it('leaves the original distribution tab inventory unchanged', () => {
    isGhostfolioNg = false;
    const fixture = TestBed.createComponent(AboutPageComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.tabs.map(({ label }) => label)).toEqual([
      publicRoutes.about.title,
      publicRoutes.about.subRoutes.changelog.title,
      publicRoutes.about.subRoutes.license.title,
      publicRoutes.about.subRoutes.ossFriends.title
    ]);
    expect(
      fixture.nativeElement.querySelector('a[href$="/ghostfolio-ng"]')
    ).toBeNull();
  });

  it.each(['desktop', 'mobile'])(
    'adds one identifiable guide tab on %s',
    (device) => {
      deviceType = device;
      const fixture = TestBed.createComponent(AboutPageComponent);
      fixture.detectChanges();
      const tabs = fixture.componentInstance.tabs.filter(
        ({ label }) => label === 'Ghostfolio-NG'
      );
      expect(tabs).toHaveLength(1);
      expect(tabs[0].iconName).toBe('book-outline');
      const link = fixture.nativeElement.querySelector(
        'a[href="/about/ghostfolio-ng"]'
      );
      expect(link.getAttribute('aria-label')).toBe('Ghostfolio-NG');
    }
  );
});
