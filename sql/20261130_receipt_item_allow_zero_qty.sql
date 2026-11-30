-- An opening-balance receipt lists every product, including those carried over at zero,
-- so the stock page can show them as remaining 0. Manual receipts still require a
-- positive quantity in the API validation.
ALTER TABLE public.inventory_receipt_item
  DROP CONSTRAINT inventory_receipt_item_received_qty_check,
  ADD CONSTRAINT inventory_receipt_item_received_qty_check CHECK (received_qty >= 0);
