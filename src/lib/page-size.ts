// The "ทั้งหมด" page size: large enough that one page holds every row.
export const ALL_PAGE_SIZE = 100000;
export const PAGE_SIZE_OPTIONS = [20, 50, 100, ALL_PAGE_SIZE] as const;

export const isPageSizeOption = (size: number) => (PAGE_SIZE_OPTIONS as readonly number[]).includes(size);

export const pageSizeLabel = (size: number) => (size === ALL_PAGE_SIZE ? 'ทั้งหมด' : String(size));
