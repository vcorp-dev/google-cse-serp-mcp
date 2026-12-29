export const MOCK_SERPER_WEB = {
  searchParameters: {
    q: 'google custom search api alternative',
    gl: 'us',
    hl: 'en',
    type: 'search',
    engine: 'google',
  },
  knowledgeGraph: {
    title: 'Google Programmable Search Engine',
    type: 'Web service',
    website: 'https://programmablesearchengine.google.com/',
    description: 'Platform provided by Google that allows web developers to feature specialized information in web searches.',
    descriptionSource: 'Wikipedia',
    descriptionLink: 'https://en.wikipedia.org/wiki/Google_Programmable_Search_Engine',
    attributes: {
      Developer: 'Google',
    },
  },
  answerBox: {
    title: 'Google Custom Search JSON API Shutdown',
    snippet: 'Google Custom Search JSON API is scheduled to shut down on January 1, 2027.',
    link: 'https://developers.google.com/custom-search/v1/overview',
  },
  organic: [
    {
      title: 'Custom Search JSON API | Programmable Search Engine <Docs>',
      link: 'https://developers.google.com/custom-search/v1/overview',
      snippet: 'The Custom Search JSON API lets you develop websites and apps to retrieve and display Google search results programmatically.',
      date: 'Dec 10, 2026',
      position: 1,
      sitelinks: [
        { title: 'Introduction', link: 'https://developers.google.com/custom-search/v1/introduction' },
        { title: 'Pricing', link: 'https://developers.google.com/custom-search/v1/overview#pricing' },
      ],
    },
    {
      title: 'Best Google Custom Search API Alternatives for 2027',
      link: 'https://example.com/blog/google-cse-alternatives?ref=nav',
      snippet: 'Compare drop-in customsearch/v1 replacements with zero parser rewrites and high reliability.',
      imageUrl: 'https://example.com/images/cse-guide.png',
      rating: 4.9,
      ratingCount: 128,
      position: 2,
    },
    {
      title: 'Serper.dev - Fast Google Search API',
      link: 'https://serper.dev/',
      snippet: 'The world fastest and cheapest Google Search API for developers and AI agents.',
      position: 3,
    },
    {
      title: 'DataForSEO SERP API Documentation',
      link: 'https://docs.dataforseo.com/v3/serp/google/organic/live/advanced/',
      snippet: 'Real-time Google SERP API with structured organic results, PAA, and knowledge graph.',
      position: 4,
    },
    {
      title: 'MCP Official Registry - Model Context Protocol',
      link: 'https://registry.modelcontextprotocol.io/',
      snippet: 'Discover official MCP servers for search, data extraction, and developer workflows.',
      position: 5,
    },
    {
      title: 'Result 6 - Migration Guide',
      link: 'https://docs.example.org/migrate-cse',
      snippet: 'Step-by-step migration guide off Google Custom Search JSON API before Jan 1, 2027.',
      position: 6,
    },
  ],
  peopleAlsoAsk: [
    {
      question: 'Is Google Custom Search JSON API shutting down?',
      snippet: 'Yes, Google announced the Custom Search JSON API will shut down on January 1, 2027.',
      title: 'Custom Search JSON API Overview',
      link: 'https://developers.google.com/custom-search/v1/overview',
    },
  ],
  relatedSearches: [
    { query: 'google custom search json api deprecation' },
    { query: 'serper api vs google custom search' },
  ],
  credits: 1,
};

export const MOCK_SERPER_IMAGES = {
  searchParameters: { q: 'sunset mountains', type: 'images', gl: 'us' },
  images: [
    {
      title: 'Alpine Sunset Peak',
      imageUrl: 'https://images.example.com/alpine-sunset.png',
      imageWidth: 1920,
      imageHeight: 1080,
      thumbnailUrl: 'https://images.example.com/thumb/alpine-sunset.jpg',
      thumbnailWidth: 300,
      thumbnailHeight: 168,
      source: 'Example Gallery',
      domain: 'images.example.com',
      link: 'https://images.example.com/gallery/alpine-sunset',
      position: 1,
    },
  ],
  credits: 1,
};

export const MOCK_DATAFORSEO_WEB = {
  status_code: 20000,
  status_message: 'Ok.',
  tasks: [
    {
      status_code: 20000,
      status_message: 'Ok.',
      cost: 0.002,
      result: [
        {
          keyword: 'google custom search api alternative',
          se_results_count: 420000,
          items: [
            {
              type: 'organic',
              rank_group: 1,
              title: 'Fallback Result from DataForSEO',
              url: 'https://fallback.example.com/cse-guide',
              description: 'Reliable fallback Google Custom Search replacement powered by DataForSEO.',
            },
            {
              type: 'people_also_ask',
              items: [
                {
                  title: 'What replaces Google CSE?',
                  expanded_element: [
                    {
                      title: 'Drop-in CSE API',
                      url: 'https://fallback.example.com/cse-guide',
                      description: 'Use a customsearch/v1 compatible API.',
                    },
                  ],
                },
              ],
            },
            {
              type: 'related_searches',
              items: ['google cse migration', 'customsearch v1 alternative'],
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Create a mock Response-like object compatible with fetchJsonWithRetry.
 */
export function mockJsonResponse(body, status = 200, headers = {}) {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => normalizedHeaders.get(name.toLowerCase()) ?? null,
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}
