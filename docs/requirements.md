# Requirements

Scope for version 1.0. The milestone that delivers each requirement is in the [roadmap](roadmap.md).

## Functional

| ID    | Requirement                                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------- |
| FR-01 | A responsive, static, Polish-language starter for a multi-page business website, with validated content       |
| FR-02 | A demo site for a clearly labelled fictional business: home, services, two service pages, about, contact, 404 |
| FR-03 | An offline audit CLI for a finished build, with JSON and Markdown reports                                     |
| FR-04 | Build profiles with explicit [indexing rules](indexing-policy.md)                                             |
| FR-05 | Agent instructions, skills and read-only reviewers                                                            |
| FR-06 | Templates for client brief, SEO plan, handoff and maintenance                                                 |
| FR-07 | A second fictional site made from the starter without changing the first                                      |

## Quality

| ID    | Requirement                                                                                                    |
| ----- | -------------------------------------------------------------------------------------------------------------- |
| QR-01 | Checks pass on Windows and Linux from a clean `npm ci`                                                         |
| QR-02 | At least 90% line and 90% branch coverage of the audit core                                                    |
| QR-03 | Every blocking audit rule has a passing and a failing test case                                                |
| QR-04 | WCAG 2.2 AA is the design target, with automated and manual checks; no conformance claim from automation alone |
| QR-05 | Lab performance is reported as lab data, never as real-user data                                               |

## Not in version 1.0

Shop, sign-in, payments, admin panel, remote crawling, paid keyword data, automatic publishing, live contact forms, analytics and cookies.

The project never invents reviews, accreditations, completed projects, prices or search metrics.
