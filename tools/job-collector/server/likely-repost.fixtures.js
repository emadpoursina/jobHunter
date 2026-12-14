// Sanitized fixtures for likely-repost detection. Company names, titles, and
// reserved example.com links only — no contact addresses, no personal data.
export const KNOWN_REPOST_FIXTURES = [
  {
    label: '18/02',
    earlier: { company: 'Spadana', title: 'Senior Test Engineer' },
    later: { company: 'Espadana', title: 'Senior Test Engineer' },
    expectedMatch: 'company_title',
  },
  {
    label: '22/20',
    earlier: { company: 'Persia', title: 'Khodro Senior Fullstack' },
    later: { company: 'Persia', title: 'Khodro' },
    expectedMatch: 'company_title',
  },
  {
    label: '25/17',
    earlier: { company: 'Angie', title: 'Dotnet Developer' },
    later: { company: 'Angie', title: 'Dotnet' },
    expectedMatch: 'company_title',
  },
  {
    label: '29/28',
    earlier: { company: 'Ronexer', title: 'Senior Product Engineer Ai' },
    later: { company: 'Ronexer', title: 'Ronexer' },
    expectedMatch: 'company_title',
  },
];

export const LINK_FIXTURE = {
  earlier: {
    company: 'Link Fixture GmbH',
    title: 'Backend Engineer',
    source_url: 'https://example.com/jobs/backend-1/',
  },
  later: {
    company: 'Other Link Fixture Ltd',
    title: 'Different Role',
    source_url: 'https://example.com/jobs/backend-1',
  },
};

export const CONTACT_FIXTURE = {
  earlier: {
    company: 'Contact Fixture Co',
    title: 'Platform Engineer',
    contact: 'agent-contact-marker',
  },
  later: {
    company: 'Another Contact Fixture Co',
    title: 'Unrelated Role',
    contact: 'agent-contact-marker',
  },
};

export const DIFFERENT_COMPANY_SAME_TITLE = {
  earlier: { company: 'Alpha Fixture', title: 'Senior Backend Engineer' },
  later: { company: 'Beta Fixture', title: 'Senior Backend Engineer' },
};
