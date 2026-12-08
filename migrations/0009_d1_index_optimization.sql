-- Wave 3: Cloudflare D1 Index Optimization
-- Ensure essential read indexes exist for date-range/join queries and drop low-cardinality index on products(is_active).

CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales (created_at);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_at ON stock_movements (created_at);

DROP INDEX IF EXISTS idx_products_active;
