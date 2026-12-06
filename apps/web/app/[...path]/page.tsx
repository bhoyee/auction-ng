import { notFound } from 'next/navigation';
import { buyerResourceIdSchema } from '@auction-ng/shared';
import { DealsListingPage } from '../../components/deals-listing-page';
import { BuyerLink, BuyerPanel, BuyerStack } from '@auction-ng/ui/web/buyer';
import { CategoryIconTile } from '@auction-ng/ui/web/category-icons';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
import {
  publicCategories,
  publicLocations,
  publicMarketplace,
} from '../../lib/catalogue';
import { publicSupportEmail, whatsappContact } from '../../lib/support';
import { HelpAnswer, HelpCentre } from '@auction-ng/ui/web/help-centre';
import { helpBlockText, helpSupport } from '../../lib/help-content';
import { helpArticle, helpCentreTopics } from '../../lib/help-articles';

export default async function BuyerRoute({
  params,
  searchParams,
}: {
  params: Promise<{ path: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { path } = await params;
  const [section, id] = path;
  if (section === 'categories' && !id) {
    const catalogue = await publicMarketplace();
    return (
      <BuyerPage title="Browse categories">
        {catalogue.categories.length ? (
          // Compact icon tiles, six to a row on desktop (2026-11-29).
          <nav aria-label="Categories" className="agn-category-chips">
            {catalogue.categories.map((category) => (
              <CategoryIconTile
                key={category.id}
                href={`/categories/${category.id}`}
                name={category.name}
                icon={category.icon}
              />
            ))}
          </nav>
        ) : (
          <EmptyState title="Categories are being prepared">
            Check back when the first deals are published.
          </EmptyState>
        )}
      </BuyerPage>
    );
  }
  if (
    ((section === 'ending-soon' || section === 'deals') && path.length === 1) ||
    (section === 'categories' &&
      id &&
      buyerResourceIdSchema.safeParse(id).success &&
      path.length === 2)
  ) {
    const query = await searchParams;
    // The category list is cached for 30 seconds; a category added since
    // then is checked once more against a fresh list before "not found".
    const category =
      section === 'categories'
        ? ((await publicCategories()).items.find((value) => value.id === id) ??
          (await publicCategories(true)).items.find((value) => value.id === id))
        : undefined;
    if (section === 'categories' && !category) notFound();
    return (
      <DealsListingPage
        section={section === 'ending-soon' ? 'ending-soon' : 'all'}
        title={
          category?.name ?? (section === 'deals' ? 'All Deals' : 'Ending Soon')
        }
        categoryId={section === 'categories' ? id : undefined}
        params={query}
      />
    );
  }
  if (section === 'locations' && path.length === 1) {
    const locations = await publicLocations();
    return (
      <BuyerPage
        narrow
        title="Pickup locations"
        description="Each lot identifies its pickup warehouse. Confirm the location before you bid."
      >
        <BuyerStack>
          {locations.items.length ? (
            locations.items.map((location) => (
              <BuyerPanel key={location.id}>
                <h2>{location.name}</h2>
                <p>
                  Use your paid invoice and private pickup pass when collecting.
                  Confirm opening hours with the warehouse before travelling.
                </p>
              </BuyerPanel>
            ))
          ) : (
            <EmptyState title="Pickup locations are being prepared">
              Location details will be published alongside deals.
            </EmptyState>
          )}
        </BuyerStack>
      </BuyerPage>
    );
  }
  if (section === 'help' && path.length === 2 && id) {
    const article = await helpArticle(id);
    if (!article) notFound();
    return (
      <BuyerPage
        title={article.title}
        description={article.summary || undefined}
      >
        <BuyerStack>
          <div className="agn-help-article">
            <HelpAnswer blocks={article.body} />
          </div>
          <p>
            <BuyerLink href="/help">Back to the help centre</BuyerLink>
            {' · '}
            <BuyerLink href="/customer-service">
              Still need help? Chat with us
            </BuyerLink>
          </p>
        </BuyerStack>
      </BuyerPage>
    );
  }
  if (section === 'help' && path.length === 1) {
    const helpTopics = await helpCentreTopics();
    const faq = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: helpTopics.flatMap((topic) =>
        topic.questions.map((question) => ({
          '@type': 'Question',
          name: question.question,
          acceptedAnswer: {
            '@type': 'Answer',
            text: question.answer.map(helpBlockText).join(' '),
          },
        })),
      ),
    };
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(faq).replace(/</g, '\\u003c'),
          }}
        />
        <HelpCentre
          topics={helpTopics}
          contact={{
            ...helpSupport,
            whatsappHref: whatsappContact(process.env.SUPPORT_WHATSAPP_NUMBER),
            email: publicSupportEmail(),
          }}
        />
      </>
    );
  }
  notFound();
}
