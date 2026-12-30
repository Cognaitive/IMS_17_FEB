import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { AuthProvider } from './context/AuthContext'
import PrivateRoute from './components/PrivateRoute'
import ViewAsBanner from './components/ViewAsBanner'
import Login from './pages/Login'
import Register from './pages/Register'
import Dashboard from './pages/Dashboard'
import ActivityHistory from './pages/ActivityHistory'
import ListingAudit from './pages/ListingAudit'
import NewListings from './pages/NewListings'
import EnrichmentStatus from './pages/EnrichmentStatus'
import MismatchQueue from './pages/MismatchQueue'
import Footer from './components/Footer'
import MyStoreLayout from './components/my-store/MyStoreLayout'
import StoreDashboard from './pages/my-store/StoreDashboard'
import StoreOrders from './pages/my-store/StoreOrders'
import StoreCoupons from './pages/my-store/StoreCoupons'
import StoreBlogs from './pages/my-store/StoreBlogs'
import StoreReviews from './pages/my-store/StoreReviews'
import StoreCustomers from './pages/my-store/StoreCustomers'
import StoreCustomersList from './pages/my-store/StoreCustomersList'
import StoreQueries from './pages/my-store/StoreQueries'
import StoreStaffs from './pages/my-store/StoreStaffs'
import StoreAnalytics from './pages/my-store/StoreAnalytics'
import BoutiqueRedirect from './pages/dashboard/BoutiqueRedirect'
import './App.css'

function App() {
  return (
    <AuthProvider>
      <Toaster position="top-right" toastOptions={{ duration: 4000 }} />
      <Router>
        <div className="app">
          <ViewAsBanner />
          <div className="app-main">
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route
                path="/dashboard"
                element={
                  <PrivateRoute>
                    <Dashboard />
                  </PrivateRoute>
                }
              />
              <Route
                path="/activity-history"
                element={
                  <PrivateRoute>
                    <ActivityHistory />
                  </PrivateRoute>
                }
              />
              <Route
                path="/listing-audit"
                element={
                  <PrivateRoute>
                    <ListingAudit />
                  </PrivateRoute>
                }
              />
              <Route
                path="/new-listings"
                element={
                  <PrivateRoute>
                    <NewListings />
                  </PrivateRoute>
                }
              />
              <Route
                path="/enrichment-status"
                element={
                  <PrivateRoute>
                    <EnrichmentStatus />
                  </PrivateRoute>
                }
              />
              <Route
                path="/mismatch-queue"
                element={
                  <PrivateRoute>
                    <MismatchQueue />
                  </PrivateRoute>
                }
              />
              
              {/* E-Commerce Admin Routes */}
              <Route path="/my-store" element={<PrivateRoute><MyStoreLayout /></PrivateRoute>}>
                <Route index element={<Navigate to="dashboard" replace />} />
                <Route path="dashboard" element={<StoreDashboard />} />
                <Route path="orders" element={<StoreOrders />} />
                <Route path="coupons" element={<StoreCoupons />} />
                <Route path="blogs" element={<StoreBlogs />} />
                <Route path="reviews" element={<StoreReviews />} />
                <Route path="seo" element={<StoreCustomers />} />
                <Route path="customers" element={<StoreCustomersList />} />
                <Route path="queries" element={<StoreQueries type="query" />} />
                <Route path="tickets" element={<StoreQueries type="ticket" />} />
                <Route path="staffs" element={<StoreStaffs />} />
                <Route path="analytics" element={<StoreAnalytics />} />
              </Route>
              
              <Route path="/boutique" element={<PrivateRoute><BoutiqueRedirect kind="home" /></PrivateRoute>} />
              <Route path="/boutique/staff" element={<PrivateRoute><BoutiqueRedirect kind="staffList" /></PrivateRoute>} />
              <Route path="/boutique/staff/:staffId" element={<PrivateRoute><BoutiqueRedirect kind="staff" /></PrivateRoute>} />
              <Route path="/boutique/sales" element={<PrivateRoute><BoutiqueRedirect kind="sales" /></PrivateRoute>} />
              <Route path="/boutique/customers" element={<PrivateRoute><BoutiqueRedirect kind="customers" /></PrivateRoute>} />
              <Route path="/boutique/customers/:customerId" element={<PrivateRoute><BoutiqueRedirect kind="customer" /></PrivateRoute>} />
              <Route path="/" element={<Navigate to="/dashboard" replace />} />
            </Routes>
          </div>
          <Footer />
        </div>
      </Router>
    </AuthProvider>
  )
}

export default App

