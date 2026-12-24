import { requiredTestValue } from '@ghostfolio/client/testing/required-test-value';
import { DataService } from '@ghostfolio/ui/services';

import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

import { ResourcesGuidesComponent } from './resources-guides.component';
import { routes } from './resources-guides.routes';

describe('Resources guides', () => {
  async function renderGuides(isGhostfolioNg: unknown) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'resources/guides', children: routes }]),
        {
          provide: DataService,
          useValue: { fetchInfo: () => ({ isGhostfolioNg }) }
        }
      ]
    });

    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/resources/guides', ResourcesGuidesComponent);

    return requiredTestValue(harness.routeNativeElement);
  }

  it('links to all three broker guides from the NG broker section', async () => {
    const page = await renderGuides(true);
    const section = requiredTestValue(page.querySelector('#broker-import'));
    const links = Array.from(section.querySelectorAll('a'));

    expect(section.querySelector('h2')?.textContent).toBe('Broker Import');
    expect(
      Array.from(section.querySelectorAll('h3'), (heading) =>
        heading.textContent.trim()
      )
    ).toEqual([
      'Directa — Full support',
      'Questrade — Full CSV Import',
      'Interactive Brokers — Experimental Preview'
    ]);
    expect(links.map((link) => link.href)).toEqual([
      'https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-directa-import.md',
      'https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-questrade-import.md',
      'https://github.com/piggei/ghostfolio/blob/integration/ghostfolio-all-pr/docs/ng-ibkr-flex-import.md'
    ]);
    for (const link of links) {
      expect(link.target).toBe('_blank');
      expect(link.relList.contains('noopener')).toBe(true);
      expect(link.relList.contains('noreferrer')).toBe(true);
    }
  });

  it.each([false, undefined, null, 'true'])(
    'keeps the existing guides and hides broker instructions for flag %s',
    async (flag) => {
      const page = await renderGuides(flag);

      expect(page.querySelector('#import-data')).not.toBeNull();
      expect(page.querySelector('#cash-management')).not.toBeNull();
      expect(page.querySelector('#broker-import')).toBeNull();
    }
  );
});
