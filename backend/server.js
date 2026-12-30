const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const connectDB = require("./config/database");
const errorHandler = require("./middleware/errorHandler");
const rateLimit = require("express-rate-limit");
const DashboardStats = require("./models/DashboardStats");
const { Product } = require("./models/Product");
const { recomputeDashboardStats } = require("./utils/recomputeDashboardStats");
const { ensureChristmasCoupon } = require("./utils/ensureChristmasCoupon");

// Load env vars
dotenv.config();

// Initialize app
const app = express();

// Rate limiter: 100 requests per minute per IP
const generalLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 100, // limit each IP to 100 requests per windowMs
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  message: {
    success: false,
    message: "Too many requests from this IP, please try again after a minute."
  }
});

// Apply rate limiter to all api routes
app.use("/api", generalLimiter);

// Allow multiple origins (development and production)
const frontendUrls = process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(',').map(url => url.trim()) : [];
const allowedOrigins = [
  ...frontendUrls,
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5180",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174",
  "http://127.0.0.1:5180",
  "http://127.0.0.1:3000",
  "https://inventory.samaywatch.in",
  "https://test.samaywatch.in",
  "https://samaywatch.in",
  "https://www.samaywatch.in",
  "https://samaywatch.com",
  "https://www.samaywatch.com",
].map(url => url.replace(/\/+$/, "")).filter(Boolean)

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (server-to-server calls, webhooks, curl)
    if (!origin) return callback(null, true)

    // Any https subdomain of our own domains is allowed too (www, test, inventory, ...)
    const isOwnDomain = /^https:\/\/([a-z0-9-]+\.)*samaywatch\.(in|com)$/i.test(origin)

    if (allowedOrigins.includes(origin) || isOwnDomain) {
      callback(null, true)
    } else {
      console.warn(`CORS blocked origin: ${origin}`)
      callback(null, false)
    }
  },
  credentials: true,
}));

// Enable response compression for faster API responses
const compression = require("compression");
app.use(compression());

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: false, limit: "10mb" }));

// Serve static files from uploads folder
const path = require("path");
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// Routes
const brandRoutes = require("./routes/brandRoutes");
app.use("/api/auth", require("./routes/authRoutes"));
app.use("/api/products", require("./routes/productRoutes"));
app.use("/api/enrichment", require("./routes/enrichmentRoutes"));
app.use("/api/store/products", require("./routes/storeProductRoutes"));
app.use("/api/store/brands", brandRoutes);
app.use("/api/store", require("./routes/storeOrderRoutes"));
app.use("/api/store/queries", require("./routes/storeQueryRoutes"));
app.use("/api/orders", require("./routes/orderRoutes"));
app.use("/api/dashboard", require("./routes/dashboardRoutes"));
app.use("/api/export", require("./routes/exportRoutes"));
app.use("/api/import", require("./routes/importRoutes"));
app.use("/api/activity-logs", require("./routes/activityLogRoutes"));
app.use("/api/store-admin", require("./routes/storeAdminRoutes"));
app.use("/api/blogs", require("./routes/blogRoutes"));
app.use("/api/analytics", require("./routes/analyticsRoutes"));
app.use("/api/notifications", require("./routes/notificationRoutes"));
app.use("/api/owner", require("./routes/ownerRoutes"));
app.use("/api/mismatch-reports", require("./routes/mismatchReportRoutes"));
app.use("/api/internal", require("./routes/internalJobRoutes"));
app.use("/api/boutique", require("./routes/boutiquePortalRoutes"));

// Dynamic XML Sitemap for Search Engine Crawlers
const sitemapController = require("./controllers/sitemapController");
app.get("/sitemap.xml", sitemapController.getSitemapXml);
app.get("/api/sitemap.xml", sitemapController.getSitemapXml);

// Health check
app.get("/api/health", (req, res) => {
  res.json({ success: true, message: "Server is running" });
});

// Error handler
app.use(errorHandler);

async function startServer() {
  // Connect to database first (so bootstrap queries are safe)
  await connectDB();

  try {
    await ensureChristmasCoupon();
    console.log("✅ CHRISTMAS10 coupon is active (10% off, max ₹2000)");
  } catch (couponErr) {
    console.error("❌ Failed to ensure CHRISTMAS10 coupon:", couponErr.message);
  }

  // Start server
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, () => {
    console.log(`✅ Server running on port ${PORT}`);
    console.log(`📍 Health check: http://localhost:${PORT}/api/health`);
    console.log(`🌐 Frontend URL: ${process.env.FRONTEND_URL || "http://localhost:5173"}`);

    const { startMismatchQueueSchedule } = require("./jobs/mismatchQueue");
    startMismatchQueueSchedule();

    // One-time bootstrap (non-blocking):
    // If stats doc is default zeros but products exist, recompute in background.
    setImmediate(async () => {
      try {
        const stats = await DashboardStats.getStats();
        const isAllZero =
          (stats.totalProducts || 0) === 0 &&
          (stats.totalStock || 0) === 0 &&
          (stats.totalStoreValue || 0) === 0 &&
          (stats.outOfStockCount || 0) === 0;

        if (!isAllZero) return;

        const productsCount = await Product.estimatedDocumentCount();
        if (productsCount === 0) return;

        console.log("🔄 Bootstrapping dashboard stats from existing products...");
        await recomputeDashboardStats();
        console.log("✅ Dashboard stats bootstrapped.");
      } catch (e) {
        console.error("❌ Dashboard stats bootstrap failed:", e);
      }
    });
  });
}

if (require.main === module) {
  startServer().catch((e) => {
    console.error("❌ Failed to start server:", e);
    process.exit(1);
  });
}

module.exports = app;

// Trigger reload for Port 587 SMTP configuration update



