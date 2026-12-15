const icon = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const paintReservoir = icon('<path d="M8 3h8v4l3 3v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-9l3-3ZM8 7h8M5 14q3-2 7 0t7 0M8 18h3"/>');
export const paintDynamics = icon('<circle cx="12" cy="8" r="6"/><circle cx="8" cy="15" r="6"/><circle cx="16" cy="15" r="6"/>');
export const paintImpasto = icon('<path d="M2 18q4-1 7-9l3-6 3 7q2 5 7 8H2ZM7 18q4-3 5-9 1 6 5 9M4 21h16"/>');
