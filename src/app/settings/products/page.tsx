'use client';

import { Suspense, useState, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Swal from 'sweetalert2';
import { Check, X, Pencil, Trash2, ChevronUp, ChevronDown, FilePenLine, ArrowUpDown } from 'lucide-react';
import { formatBaht } from '@/lib/format-baht';
import { useAllowedActions } from '@/hooks/use-allowed-actions';
import { useGridState, writeGridParams } from '@/hooks/use-grid-state';

const GRID_DEFAULTS = { sortBy: 'code', sortOrder: 'asc' } as const;

type Product = {
  id: number;
  code: string;
  category: string;
  name: string;
  type: string;
  subtype: string;
  unit: string;
  purchase_department_id?: number | null;
  cost_price?: number | null;
  sell_price?: number | null;
  stock_balance?: number | null;
  stock_value?: number | null;
  seller_code?: string | null;
  image?: string | null;
  flag_activate?: boolean;
  admin_note?: string | null;
  is_active?: boolean;
  allow_in_plan?: boolean;
  allow_out_of_plan?: boolean;
};

interface CategoryOption {
  category: string;
  type: string;
  subtype: string | null;
}

interface SellerOption {
  code: string;
  name: string;
}

interface DepartmentOption {
  id: number;
  name: string;
  department_code?: string | null;
}

interface ProductFormData {
  code: string;
  category: string;
  name: string;
  type: string;
  subtype: string;
  unit: string;
  purchase_department_id?: number;
  cost_price?: number;
  sell_price?: number;
  stock_balance?: number;
  stock_value?: number;
  seller_code?: string;
  image?: string;
  admin_note?: string;
  is_active: boolean;
  // Only the modal sends these; the inline row editor leaves them out so it never overwrites them.
  allow_in_plan?: boolean;
  allow_out_of_plan?: boolean;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50];

function ProductsPageContent() {
  const { canCreate, canEdit, canDelete } = useAllowedActions('/products');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialCodeFilter = searchParams.get('code') || '';
  const initialNameFilter = searchParams.get('name') || '';
  const initialCategoryFilter = searchParams.get('category') || '';
  const initialTypeFilter = searchParams.get('type') || '';
  const initialSubtypeFilter = searchParams.get('subtype') || '';
  const [products, setProducts] = useState<Product[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [formData, setFormData] = useState<ProductFormData>({
    code: '',
    category: '',
    name: '',
    type: '',
    subtype: '',
    unit: '',
    purchase_department_id: undefined,
    cost_price: undefined,
    sell_price: undefined,
    stock_balance: undefined,
    stock_value: undefined,
    seller_code: '',
    image: '',
    admin_note: '',
    is_active: true,
    allow_in_plan: true,
    allow_out_of_plan: true
  });

  // Validation state
  const [errors, setErrors] = useState<Record<string, string>>({});
  
  // Filter states
  const [codeFilter, setCodeFilter] = useState(initialCodeFilter);
  const [nameFilter, setNameFilter] = useState(initialNameFilter);
  const [categoryFilter, setCategoryFilter] = useState(initialCategoryFilter);
  const [typeFilter, setTypeFilter] = useState(initialTypeFilter);
  const [subtypeFilter, setSubtypeFilter] = useState(initialSubtypeFilter);

  const {
    sortBy,
    sortOrder,
    page,
    pageSize,
    setSortBy,
    setSortOrder,
    setPage,
    setPageSize,
    totalPages,
    handleSort,
    goToPage,
    handlePageSizeChange,
    applySearchParams,
  } = useGridState(searchParams, totalCount, GRID_DEFAULTS);

  // Toast state for notifications
  const [toast, setToast] = useState<{
    message: string;
    type: 'success' | 'error';
    visible: boolean;
  }>({
    message: '',
    type: 'success',
    visible: false
  });

  // Inline editing state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editData, setEditData] = useState<ProductFormData>({
    code: '',
    category: '',
    name: '',
    type: '',
    subtype: '',
    unit: '',
    purchase_department_id: undefined,
    cost_price: undefined,
    sell_price: undefined,
    stock_balance: undefined,
    stock_value: undefined,
    seller_code: '',
    image: '',
    admin_note: '',
    is_active: true
  });

  // Bulk add state
  const [showBulkForm, setShowBulkForm] = useState(false);
  const [bulkRecords, setBulkRecords] = useState<any[]>([]);

  // Dynamic filter options (fetched from API)
  const [categories, setCategories] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [subtypes, setSubtypes] = useState<string[]>([]);
  const [units, setUnits] = useState<string[]>([]);
  const [sellerCodes, setSellerCodes] = useState<string[]>([]);
  const [sellerOptions, setSellerOptions] = useState<SellerOption[]>([]);
  const [departmentOptions, setDepartmentOptions] = useState<DepartmentOption[]>([]);
  const [categoryOptions, setCategoryOptions] = useState<CategoryOption[]>([]);

  useEffect(() => {
    fetchFilterOptions();
  }, []);

  // Fetch products when filters or sorting change
  useEffect(() => {
    fetchProducts();
  }, [codeFilter, nameFilter, categoryFilter, typeFilter, subtypeFilter, sortBy, sortOrder, page, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [codeFilter, nameFilter, categoryFilter, typeFilter, subtypeFilter, sortBy, sortOrder]);

  useEffect(() => {
    const nextCode = searchParams.get('code') || '';
    const nextName = searchParams.get('name') || '';
    const nextCategory = searchParams.get('category') || '';
    const nextType = searchParams.get('type') || '';
    const nextSubtype = searchParams.get('subtype') || '';

    setCodeFilter((prev) => (prev === nextCode ? prev : nextCode));
    setNameFilter((prev) => (prev === nextName ? prev : nextName));
    setCategoryFilter((prev) => (prev === nextCategory ? prev : nextCategory));
    setTypeFilter((prev) => (prev === nextType ? prev : nextType));
    setSubtypeFilter((prev) => (prev === nextSubtype ? prev : nextSubtype));
    applySearchParams(searchParams);
  }, [searchParams]);

  useEffect(() => {
    const params = new URLSearchParams();

    if (codeFilter) params.set('code', codeFilter);
    if (nameFilter) params.set('name', nameFilter);
    if (categoryFilter) params.set('category', categoryFilter);
    if (typeFilter) params.set('type', typeFilter);
    if (subtypeFilter) params.set('subtype', subtypeFilter);
    writeGridParams(params, { sortBy, sortOrder, page, pageSize }, GRID_DEFAULTS);

    const nextUrl = params.toString() ? `${pathname}?${params.toString()}` : pathname;
    const currentUrl = searchParams.toString() ? `${pathname}?${searchParams.toString()}` : pathname;

    if (nextUrl !== currentUrl) {
      router.replace(nextUrl, { scroll: false });
    }
  }, [pathname, router, searchParams, codeFilter, nameFilter, categoryFilter, typeFilter, subtypeFilter, sortBy, sortOrder, page, pageSize]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: name.includes('price') || name.includes('value') ? (value ? parseFloat(value) : undefined) :
               name === 'stock_balance' ? (value ? parseInt(value) : undefined) :
               name === 'purchase_department_id' ? (value ? parseInt(value, 10) : undefined) : value
    }));

    // Clear error when user starts typing
    if (errors[name]) {
      setErrors(prev => {
        const newErrors = { ...prev };
        delete newErrors[name];
        return newErrors;
      });
    }
  };

  const fetchFilterOptions = async () => {
    try {
      const response = await fetch('/api/products/filters');
      if (response.ok) {
        const data = await response.json();
        setCategories(data.categories || []);
        setTypes(data.types || []);
        setSubtypes(data.subtypes || []);
        setUnits(data.units || []);
        setSellerCodes(data.seller_codes || []);
        setSellerOptions(data.seller_options || []);
        setDepartmentOptions(data.department_options || []);
        setCategoryOptions(data.category_options || []);
      }
    } catch (error) {
      console.error('Error fetching filter options:', error);
    }
  };

  const availableFilterTypes = useMemo(() => {
    if (!categoryFilter) {
      return types;
    }

    return Array.from(
      new Set(
        categoryOptions
          .filter((option) => option.category === categoryFilter)
          .map((option) => option.type)
          .filter(Boolean)
      )
    );
  }, [categoryFilter, categoryOptions, types]);

  const availableFilterSubtypes = useMemo(() => {
    return Array.from(
      new Set(
        categoryOptions
          .filter((option) => {
            const categoryMatched = categoryFilter ? option.category === categoryFilter : true;
            const typeMatched = typeFilter ? option.type === typeFilter : true;
            return categoryMatched && typeMatched;
          })
          .map((option) => option.subtype)
          .filter(Boolean)
      )
    ) as string[];
  }, [categoryFilter, typeFilter, categoryOptions]);

  useEffect(() => {
    if (typeFilter && !availableFilterTypes.includes(typeFilter)) {
      setTypeFilter('');
      setSubtypeFilter('');
    }
  }, [availableFilterTypes, typeFilter]);

  useEffect(() => {
    if (subtypeFilter && !availableFilterSubtypes.includes(subtypeFilter)) {
      setSubtypeFilter('');
    }
  }, [availableFilterSubtypes, subtypeFilter]);

  const filteredTypeOptions = formData.category
    ? Array.from(
        new Set(
          categoryOptions
            .filter((option) => option.category === formData.category)
            .map((option) => option.type)
            .filter(Boolean)
        )
      )
    : types;

  const filteredSubtypeOptions = formData.type
    ? Array.from(
        new Set(
          categoryOptions
            .filter((option) => {
              const categoryMatched = formData.category ? option.category === formData.category : true;
              return categoryMatched && option.type === formData.type;
            })
            .map((option) => option.subtype)
            .filter(Boolean)
        )
      ) as string[]
    : subtypes;

  const getDepartmentLabel = (purchase_department_id?: number | null) => {
    if (!purchase_department_id) {
      return '-';
    }

    const department = departmentOptions.find((item) => item.id === purchase_department_id);
    if (!department) {
      return '-';
    }

    return department.department_code ? `${department.department_code} - ${department.name}` : department.name;
  };

  const handleLookupChange = (name: 'category' | 'type' | 'subtype', value: string) => {
    setFormData((prev) => {
      if (name === 'category') {
        return {
          ...prev,
          category: value,
          type: '',
          subtype: '',
        };
      }

      if (name === 'type') {
        return {
          ...prev,
          type: value,
          subtype: '',
        };
      }

      return {
        ...prev,
        subtype: value,
      };
    });

    if (errors[name]) {
      setErrors((prev) => {
        const newErrors = { ...prev };
        delete newErrors[name];
        return newErrors;
      });
    }
  };

  const fetchProducts = async () => {
    try {
      setLoading(true);
      
      // Build query string with filters and sorting
      const params = new URLSearchParams();
      
      if (codeFilter) params.append('code', codeFilter);
      if (nameFilter) params.append('name', nameFilter);
      if (categoryFilter) params.append('category', categoryFilter);
      if (typeFilter) params.append('type', typeFilter);
      if (subtypeFilter) params.append('subtype', subtypeFilter);
      
      // Add sorting parameters
      params.append('order_by', sortBy);
      params.append('sort_order', sortOrder);
      params.append('page', page.toString());
      params.append('page_size', pageSize.toString());
      
      params.append('include_inactive', 'true');
      const response = await fetch(`/api/products?${params.toString()}`);
      if (!response.ok) throw new Error('Failed to fetch products');
      const data = await response.json();
      setProducts(data.data || []);
      setTotalCount(data.totalCount);
      if (data.page && data.page !== page) {
        setPage(data.page);
      }
      if (data.page_size && data.page_size !== pageSize) {
        setPageSize(data.page_size);
      }
    } catch (err) {
      console.error('Error fetching products:', err);
    } finally {
      setLoading(false);
    }
  };

  const pageStart = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = totalCount === 0 ? 0 : Math.min(totalCount, pageStart + (products.length || 0) - 1);

  // Function to get sort icon
  const getSortIcon = (column: string) => {
    if (sortBy === column) {
      return sortOrder === 'asc' ? (
        <ChevronUp className="w-4 h-4 inline-block ml-1" />
      ) : (
        <ChevronDown className="w-4 h-4 inline-block ml-1" />
      );
    }
    return <ArrowUpDown className="w-4 h-4 inline-block ml-1 text-gray-400" />;
  };
  
  // Function to get header class
  const getHeaderClass = (field: string) => {
    return `px-3 py-3 text-left text-[10px] font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100 ${
      sortBy === field ? 'bg-gray-100' : ''
    }`;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((editingProduct && !canEdit) || (!editingProduct && !canCreate)) return;
    
    // Validate required fields
    const newErrors: Record<string, string> = {};
    
    if (editingProduct && !formData.code.trim()) {
      newErrors.code = 'กรุณาระบุรหัสสินค้า';
    }
    
    if (!formData.category.trim()) {
      newErrors.category = 'กรุณาระบุหมวดหมู่';
    }
    
    if (!formData.name.trim()) {
      newErrors.name = 'กรุณาระบุชื่อสินค้า';
    }
    
    if (!formData.type.trim()) {
      newErrors.type = 'กรุณาระบุประเภท';
    }
    
    if (!formData.subtype.trim()) {
      newErrors.subtype = 'กรุณาระบุชนิดย่อย';
    }
    
    if (!formData.unit.trim()) {
      newErrors.unit = 'กรุณาระบุหน่วย';
    }

    if (!formData.allow_in_plan && !formData.allow_out_of_plan) {
      newErrors.plan_flag = 'ต้องเลือกได้อย่างน้อย 1 แบบ';
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }
    
    try {
      const url = editingProduct ? `/api/products/${editingProduct.id}` : '/api/products';
      const method = editingProduct ? 'PUT' : 'POST';
      
      const response = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(formData),
      });

      if (response.ok) {
        fetchProducts();
        resetForm();
      } else {
        const error = await response.json();
        await Swal.fire('เกิดข้อผิดพลาด', error.error || 'เกิดข้อผิดพลาดในการบันทึกข้อมูล', 'error');
      }
    } catch (error) {
      console.error('Error saving product:', error);
      await Swal.fire('เกิดข้อผิดพลาด', 'เกิดข้อผิดพลาดในการบันทึกข้อมูล', 'error');
    }
  };

  const handleEdit = (product: Product) => {
    if (!canEdit) return;
    setEditingProduct(product);
    setFormData({
      code: product.code,
      category: product.category,
      name: product.name,
      type: product.type || '',
      subtype: product.subtype || '',
      unit: product.unit || '',
      purchase_department_id: product.purchase_department_id ?? undefined,
      cost_price: product.cost_price ? Number(product.cost_price) : undefined,
      sell_price: product.sell_price ? Number(product.sell_price) : undefined,
      stock_balance: product.stock_balance || undefined,
      stock_value: product.stock_value ? Number(product.stock_value) : undefined,
      seller_code: product.seller_code || '',
      image: product.image || '',
      admin_note: product.admin_note || '',
      is_active: product.is_active ?? true,
      allow_in_plan: product.allow_in_plan ?? true,
      allow_out_of_plan: product.allow_out_of_plan ?? true
    });
    setShowForm(true);
  };

  const handleDelete = async (id: number) => {
    if (!canDelete) return;
    const result = await Swal.fire({
      title: 'คุณแน่ใจหรือไม่?',
      text: 'คุณจะไม่สามารถกู้คืนสินค้านี้ได้!',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#d33',
      cancelButtonColor: '#3085d6',
      confirmButtonText: 'ใช่, ลบเลย!',
      cancelButtonText: 'ยกเลิก'
    });

    if (result.isConfirmed) {
      try {
        const response = await fetch(`/api/products/${id}`, {
          method: 'DELETE',
        });

        if (response.ok) {
          await Swal.fire({
            title: 'ลบแล้ว!',
            text: 'สินค้าของคุณถูกลบแล้ว',
            icon: 'success',
            confirmButtonColor: '#3085d6'
          });
          fetchProducts();
        } else {
          await Swal.fire({
            title: 'เกิดข้อผิดพลาด!',
            text: 'เกิดข้อผิดพลาดในการลบสินค้า',
            icon: 'error',
            confirmButtonColor: '#3085d6'
          });
        }
      } catch (error) {
        console.error('Error deleting product:', error);
        await Swal.fire({
          title: 'เกิดข้อผิดพลาด!',
          text: 'เกิดข้อผิดพลาดในการลบสินค้า',
          icon: 'error',
          confirmButtonColor: '#3085d6'
        });
      }
    }
  };

  const resetForm = () => {
    setEditingProduct(null);
    setFormData({
      code: '',
      category: '',
      name: '',
      type: '',
      subtype: '',
      unit: '',
      purchase_department_id: undefined,
      cost_price: undefined,
      sell_price: undefined,
      stock_balance: undefined,
      stock_value: undefined,
      seller_code: '',
      image: '',
      admin_note: '',
      is_active: true,
      allow_in_plan: true,
      allow_out_of_plan: true
    });
    setErrors({});
    setShowForm(false);
  };

  const modalInputClassName = 'mt-2 block w-full rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-900 shadow-sm outline-none transition focus:border-blue-500 focus:ring-4 focus:ring-blue-100';
  const modalErrorInputClassName = 'border-red-500 focus:border-red-500 focus:ring-red-100';
  const modalCardClassName = 'rounded-2xl border border-gray-100 bg-gray-50/80 p-4';

  // Inline editing functions
  const startInlineEdit = (product: Product) => {
    if (!canEdit) return;
    setEditingId(product.id);
    setEditData({
      code: product.code,
      category: product.category,
      name: product.name,
      type: product.type || '',
      subtype: product.subtype || '',
      unit: product.unit || '',
      purchase_department_id: product.purchase_department_id ?? undefined,
      cost_price: product.cost_price ? Number(product.cost_price) : undefined,
      sell_price: product.sell_price ? Number(product.sell_price) : undefined,
      stock_balance: product.stock_balance || undefined,
      stock_value: product.stock_value ? Number(product.stock_value) : undefined,
      seller_code: product.seller_code || '',
      image: product.image || '',
      admin_note: product.admin_note || '',
      is_active: product.is_active ?? true
    });
  };

  const saveInlineEdit = async (id: number) => {
    if (!canEdit) return;
    try {
      const response = await fetch(`/api/products/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editData)
      });

      if (response.ok) {
        setEditingId(null);
        setEditData({
          code: '', category: '', name: '', type: '', subtype: '', unit: '', purchase_department_id: undefined,
          cost_price: undefined, sell_price: undefined, stock_balance: undefined,
          stock_value: undefined, seller_code: '', image: '', admin_note: '', is_active: true
        });
        fetchProducts();

        setToast({
          message: 'บันทึกข้อมูลสำเร็จ!',
          type: 'success',
          visible: true
        });

        setTimeout(() => {
          setToast({ ...toast, visible: false });
        }, 3000);
      } else {
        setToast({
          message: 'เกิดข้อผิดพลาดในการบันทึกข้อมูล',
          type: 'error',
          visible: true
        });

        setTimeout(() => {
          setToast({ ...toast, visible: false });
        }, 3000);
      }
    } catch (error) {
      console.error('Error updating product:', error);

      setToast({
        message: 'เกิดข้อผิดพลาดในการบันทึกข้อมูล',
        type: 'error',
        visible: true
      });

      setTimeout(() => {
        setToast({ ...toast, visible: false });
      }, 3000);
    }
  };

  const cancelInlineEdit = () => {
    setEditingId(null);
    setEditData({
      code: '', category: '', name: '', type: '', subtype: '', unit: '', purchase_department_id: undefined,
      cost_price: undefined, sell_price: undefined, stock_balance: undefined,
      stock_value: undefined, seller_code: '', image: '', admin_note: '', is_active: true
    });
  };

  // Save bulk products
  const saveBulkProducts = async () => {
    if (!canCreate) return;
    try {
      // Filter out empty records (require at least code, name, category, type, subtype, unit)
      const validRecords = bulkRecords.filter(record =>
        record.code?.trim() !== '' &&
        record.name?.trim() !== '' &&
        record.category?.trim() !== '' &&
        record.type?.trim() !== '' &&
        record.subtype?.trim() !== '' &&
        record.unit?.trim() !== ''
      );

      if (validRecords.length === 0) {
        setToast({
          message: 'กรุณากรอกข้อมูลให้ครบถ้วนอย่างน้อย 1 รายการ',
          type: 'error',
          visible: true
        });
        setTimeout(() => {
          setToast({ ...toast, visible: false });
        }, 3000);
        return;
      }

      // Send all valid records to the API
      const promises = validRecords.map(record =>
        fetch('/api/products', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: record.code.trim(),
            name: record.name.trim(),
            category: record.category.trim(),
            type: record.type.trim(),
            subtype: record.subtype.trim(),
            unit: record.unit.trim(),
            cost_price: record.cost_price,
            sell_price: record.sell_price,
            stock_balance: record.stock_balance,
            stock_value: record.stock_value,
            seller_code: record.seller_code || '',
            image: record.image || '',
            admin_note: record.admin_note || ''
          })
        })
      );

      const results = await Promise.allSettled(promises);
      const successful = results.filter(result => result.status === 'fulfilled' && result.value.ok).length;
      const failed = results.length - successful;

      if (successful > 0) {
        setShowBulkForm(false);
        setBulkRecords([]);
        fetchProducts();

        setToast({
          message: `บันทึกสำเร็จ ${successful} รายการ${failed > 0 ? `, ไม่สำเร็จ ${failed} รายการ` : ''}`,
          type: 'success',
          visible: true
        });

        setTimeout(() => {
          setToast({ ...toast, visible: false });
        }, 3000);
      }

      if (failed > 0 && successful === 0) {
        setToast({
          message: 'เกิดข้อผิดพลาดในการบันทึกข้อมูลทั้งหมด',
          type: 'error',
          visible: true
        });

        setTimeout(() => {
          setToast({ ...toast, visible: false });
        }, 3000);
      }
    } catch (error) {
      console.error('Error saving bulk products:', error);

      setToast({
        message: 'เกิดข้อผิดพลาดในการบันทึกข้อมูล',
        type: 'error',
        visible: true
      });

      setTimeout(() => {
        setToast({ ...toast, visible: false });
      }, 3000);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-screen">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-blue-500"></div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      {/* Toast Notification */}
      {toast.visible && (
        <div className={`fixed top-4 right-4 z-50 p-4 rounded-lg shadow-lg transition-all duration-300 ${
          toast.type === 'success'
            ? 'bg-green-500 text-white'
            : 'bg-red-500 text-white'
        }`}>
          <div className="flex items-center gap-2">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              {toast.type === 'success' ? (
                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
              ) : (
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              )}
            </svg>
            <span>{toast.message}</span>
            <button
              onClick={() => setToast({ ...toast, visible: false })}
              className="ml-2 hover:opacity-75"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
              </svg>
            </button>
          </div>
        </div>
      )}

      <div className="flex justify-between items-center mb-6">
        <h1 className="text-3xl font-bold text-gray-800">รายการสินค้า</h1>
        <button
          onClick={() => setShowForm(true)}
          disabled={!canCreate}
          className="bg-blue-500 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded disabled:cursor-not-allowed disabled:opacity-40"
        >
          เพิ่มสินค้าใหม่
        </button>
      </div>

      {showForm && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative top-10 mx-auto w-11/12 max-w-5xl rounded-3xl bg-white shadow-2xl ring-1 ring-black/5">
            <div className="flex items-start justify-between border-b border-gray-100 px-6 py-5 md:px-8">
              <div>
                <h3 className="text-xl font-semibold text-gray-900">
                  {editingProduct ? 'แก้ไขสินค้า' : 'เพิ่มสินค้าใหม่'}
                </h3>
              </div>
              <button
                onClick={resetForm}
                className="rounded-full p-2 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-6 px-6 py-6 md:px-8 md:py-8">
              <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.3fr_0.9fr]">
                <div className="space-y-4">
                  <div className={modalCardClassName}>
                    <div className="mb-4">
                      <h4 className="text-sm font-semibold text-gray-900">ข้อมูลหลัก</h4>
                      <p className="text-xs text-gray-500">กำหนดรหัส ชื่อ หมวด ประเภท หน่วย และหน่วยงานจัดซื้อของสินค้า</p>
                    </div>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div>
                        <label className="block text-sm font-medium text-gray-700">รหัสสินค้า</label>
                        <input
                          type="text"
                          name="code"
                          value={formData.code}
                          onChange={handleInputChange}
                          required={Boolean(editingProduct)}
                          placeholder={editingProduct ? undefined : 'อัตโนมัติ'}
                          disabled={!editingProduct}
                          className={`${modalInputClassName} ${!editingProduct ? 'cursor-not-allowed bg-gray-100 text-gray-500' : ''} ${errors.code ? modalErrorInputClassName : ''}`}
                        />
                        {errors.code && <p className="mt-1 text-sm text-red-600">{errors.code}</p>}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">ชื่อสินค้า *</label>
                        <input
                          type="text"
                          name="name"
                          value={formData.name}
                          onChange={handleInputChange}
                          required
                          className={`${modalInputClassName} ${errors.name ? modalErrorInputClassName : ''}`}
                        />
                        {errors.name && <p className="mt-1 text-sm text-red-600">{errors.name}</p>}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">หมวดหมู่ *</label>
                        <select
                          name="category"
                          value={formData.category}
                          onChange={(e) => handleLookupChange('category', e.target.value)}
                          required
                          className={`${modalInputClassName} ${errors.category ? modalErrorInputClassName : ''}`}
                        >
                          <option value="">เลือกหมวดหมู่</option>
                          {categories.map((category) => (
                            <option key={category} value={category}>{category}</option>
                          ))}
                        </select>
                        {errors.category && <p className="mt-1 text-sm text-red-600">{errors.category}</p>}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">ประเภท *</label>
                        <select
                          name="type"
                          value={formData.type}
                          onChange={(e) => handleLookupChange('type', e.target.value)}
                          required
                          disabled={!formData.category && filteredTypeOptions.length === 0}
                          className={`${modalInputClassName} ${errors.type ? modalErrorInputClassName : ''}`}
                        >
                          <option value="">เลือกประเภท</option>
                          {filteredTypeOptions.map((type) => (
                            <option key={type} value={type}>{type}</option>
                          ))}
                        </select>
                        {errors.type && <p className="mt-1 text-sm text-red-600">{errors.type}</p>}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">ชนิดย่อย *</label>
                        <select
                          name="subtype"
                          value={formData.subtype}
                          onChange={(e) => handleLookupChange('subtype', e.target.value)}
                          required
                          disabled={!formData.type && filteredSubtypeOptions.length === 0}
                          className={`${modalInputClassName} ${errors.subtype ? modalErrorInputClassName : ''}`}
                        >
                          <option value="">เลือกชนิดย่อย</option>
                          {filteredSubtypeOptions.map((subtype) => (
                            <option key={subtype} value={subtype}>{subtype}</option>
                          ))}
                        </select>
                        {errors.subtype && <p className="mt-1 text-sm text-red-600">{errors.subtype}</p>}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">หน่วยนับ *</label>
                        <input
                          list="product-units"
                          type="text"
                          name="unit"
                          value={formData.unit}
                          onChange={handleInputChange}
                          required
                          className={`${modalInputClassName} ${errors.unit ? modalErrorInputClassName : ''}`}
                        />
                        <datalist id="product-units">
                          {units.map((unit) => (
                            <option key={unit} value={unit} />
                          ))}
                        </datalist>
                        {errors.unit && <p className="mt-1 text-sm text-red-600">{errors.unit}</p>}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">หน่วยงานจัดซื้อ</label>
                        <select
                          name="purchase_department_id"
                          value={formData.purchase_department_id ?? ''}
                          onChange={handleInputChange}
                          className={modalInputClassName}
                        >
                          <option value="">เลือกหน่วยงานที่มีหน้าที่จัดซื้อ</option>
                          {departmentOptions.map((department) => (
                            <option key={department.id} value={department.id}>
                              {department.department_code ? `${department.department_code} - ` : ''}{department.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-6">
                  <div className={modalCardClassName}>
                    <div className="mb-4">
                      <h4 className="text-sm font-semibold text-gray-900">ข้อมูลราคา</h4>
                      <p className="text-xs text-gray-500">กำหนดราคาทุนและราคาขายของสินค้า</p>
                    </div>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div>
                        <label className="block text-sm font-medium text-gray-700">ราคาทุน</label>
                        <input
                          type="number"
                          name="cost_price"
                          value={formData.cost_price || ''}
                          onChange={handleInputChange}
                          className={modalInputClassName}
                          step="0.01"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">ราคาขาย</label>
                        <input
                          type="number"
                          name="sell_price"
                          value={formData.sell_price || ''}
                          onChange={handleInputChange}
                          className={modalInputClassName}
                          step="0.01"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-6">
                  <div className={modalCardClassName}>
                    <div className="mb-4">
                      <h4 className="text-sm font-semibold text-gray-900">ข้อมูลเพิ่มเติม</h4>
                      <p className="text-xs text-gray-500">ข้อมูลผู้ขาย รูปภาพ และหมายเหตุการดูแลสินค้า</p>
                    </div>
                    <div className="space-y-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700">รหัสผู้ขาย</label>
                        <select
                          name="seller_code"
                          value={formData.seller_code}
                          onChange={handleInputChange}
                          className={modalInputClassName}
                        >
                          <option value="">เลือกผู้ขาย</option>
                          {sellerOptions.map((seller) => (
                            <option key={seller.code} value={seller.code}>{seller.code} - {seller.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">รูปสินค้า (URL)</label>
                        <input
                          type="text"
                          name="image"
                          value={formData.image}
                          onChange={handleInputChange}
                          className={modalInputClassName}
                          placeholder="เช่น https://example.com/image.jpg"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700">หมายเหตุ</label>
                        <textarea
                          name="admin_note"
                          value={formData.admin_note}
                          onChange={handleInputChange}
                          className={`${modalInputClassName} h-24`}
                          placeholder="ข้อมูลเพิ่มเติม ข้อสังเกต หรือการดูแล"
                        />
                      </div>
                      <label className="flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
                        <input
                          type="checkbox"
                          checked={formData.is_active}
                          onChange={(e) => setFormData((prev) => ({ ...prev, is_active: e.target.checked }))}
                          className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span>เปิดใช้งาน</span>
                      </label>
                      <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
                        <div className="mb-2 font-medium">เลือกในหน้าแผนการใช้ได้เป็น</div>
                        <div className="flex flex-wrap gap-x-6 gap-y-2">
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={formData.allow_in_plan ?? true}
                              onChange={(e) => setFormData((prev) => ({ ...prev, allow_in_plan: e.target.checked }))}
                              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                            />
                            <span>ในแผน</span>
                          </label>
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={formData.allow_out_of_plan ?? true}
                              onChange={(e) => setFormData((prev) => ({ ...prev, allow_out_of_plan: e.target.checked }))}
                              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                            />
                            <span>นอกแผน</span>
                          </label>
                        </div>
                        {errors.plan_flag && <p className="mt-2 text-xs text-red-600">{errors.plan_flag}</p>}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col-reverse gap-3 border-t border-gray-100 pt-5 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={resetForm}
                  className="inline-flex items-center justify-center rounded-xl border border-gray-300 px-5 py-3 text-sm font-medium text-gray-700 transition hover:bg-gray-50"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={editingProduct ? !canEdit : !canCreate}
                  className="inline-flex items-center justify-center rounded-xl bg-blue-600 px-5 py-3 text-sm font-medium text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {editingProduct ? 'บันทึกการแก้ไข' : 'เพิ่มสินค้า'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Add Products Modal */}
      {showBulkForm && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-6xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-xl font-bold">เพิ่มสินค้าใหม่ (5 รายการพร้อมแก้ไข)</h2>
              <button
                onClick={() => {
                  setShowBulkForm(false);
                  setBulkRecords([]);
                }}
                className="text-gray-500 hover:text-gray-700"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                </svg>
              </button>
            </div>

            <div className="mb-4">
              <div className="bg-gray-50 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-100">
                      <tr>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">ลำดับ</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">รหัสสินค้า</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">ชื่อสินค้า</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">หมวดหมู่</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">ประเภท</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">ชนิดย่อย</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">หน่วย</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">ราคาทุน (บาท)</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">ราคาขาย (บาท)</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">คงคลัง</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">มูลค่า</th>
                        <th className="px-2 py-2 text-left text-[10px] font-medium text-gray-500 uppercase">จัดการ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkRecords.map((record, index) => (
                        <tr key={record.id} className="border-b border-gray-200">
                          <td className="px-2 py-3 text-xs text-gray-900">{index + 1}</td>
                          <td className="px-2 py-3">
                            <input
                              type="text"
                              value={record.code || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].code = e.target.value;
                                setBulkRecords(updated);
                              }}
                              placeholder="รหัสสินค้า"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="text"
                              value={record.name || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].name = e.target.value;
                                setBulkRecords(updated);
                              }}
                              placeholder="ชื่อสินค้า"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="text"
                              value={record.category || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].category = e.target.value;
                                setBulkRecords(updated);
                              }}
                              placeholder="หมวดหมู่"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="text"
                              value={record.type || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].type = e.target.value;
                                setBulkRecords(updated);
                              }}
                              placeholder="ประเภท"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="text"
                              value={record.subtype || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].subtype = e.target.value;
                                setBulkRecords(updated);
                              }}
                              placeholder="ชนิดย่อย"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="text"
                              value={record.unit || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].unit = e.target.value;
                                setBulkRecords(updated);
                              }}
                              placeholder="หน่วย"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="number"
                              step="0.01"
                              value={record.cost_price || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].cost_price = e.target.value ? parseFloat(e.target.value) : undefined;
                                setBulkRecords(updated);
                              }}
                              placeholder="ราคาทุน"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="number"
                              step="0.01"
                              value={record.sell_price || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].sell_price = e.target.value ? parseFloat(e.target.value) : undefined;
                                setBulkRecords(updated);
                              }}
                              placeholder="ราคาขาย"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="number"
                              value={record.stock_balance || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].stock_balance = e.target.value ? parseInt(e.target.value) : undefined;
                                setBulkRecords(updated);
                              }}
                              placeholder="คงคลัง"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <input
                              type="number"
                              step="0.01"
                              value={record.stock_value || ''}
                              onChange={(e) => {
                                const updated = [...bulkRecords];
                                updated[index].stock_value = e.target.value ? parseFloat(e.target.value) : undefined;
                                setBulkRecords(updated);
                              }}
                              placeholder="มูลค่า"
                              className="w-full px-2 py-1 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                            />
                          </td>
                          <td className="px-2 py-3">
                            <div className="flex gap-1">
                              {bulkRecords.length < 5 && (
                                <button
                                  onClick={() => {
                                    const newRecord = {
                                      id: Math.max(...bulkRecords.map(r => r.id)) + 1,
                                      code: '', name: '', category: '', type: '', subtype: '', unit: '',
                                      cost_price: undefined, sell_price: undefined, stock_balance: undefined,
                                      stock_value: undefined, seller_code: '', image: '', admin_note: ''
                                    };
                                    setBulkRecords([...bulkRecords, newRecord]);
                                  }}
                                  className="text-green-600 hover:text-green-900 p-1"
                                  title="เพิ่มแถวใหม่"
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" />
                                  </svg>
                                </button>
                              )}
                              {bulkRecords.length > 1 && (
                                <button
                                  onClick={() => {
                                    setBulkRecords(bulkRecords.filter(r => r.id !== record.id));
                                  }}
                                  className="text-red-600 hover:text-red-900 p-1"
                                  title="ลบแถวนี้"
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M9 2a1 1 0 000 2h2a1 1 0 100-2H9z" clipRule="evenodd" />
                                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                                  </svg>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="flex gap-3">
              <button
                onClick={saveBulkProducts}
                disabled={!canCreate}
                className="flex-1 bg-blue-600 text-white py-2 rounded-md hover:bg-blue-700 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              >
                บันทึกทั้งหมด ({bulkRecords.length} รายการ)
              </button>
              <button
                onClick={() => {
                  setShowBulkForm(false);
                  setBulkRecords([]);
                }}
                className="flex-1 bg-gray-500 text-white py-2 rounded-md hover:bg-gray-600 transition-colors"
              >
                ยกเลิก
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white shadow-md rounded-lg overflow-hidden mb-4">
        {/* Filter Section */}
        <div className="px-4 py-3 bg-gray-50 border-b border-gray-200">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 mb-4">
            <div className="lg:col-span-2">
              <input
                type="text"
                value={codeFilter}
                onChange={(e) => {
                  setCodeFilter(e.target.value);
                  setPage(1);
                }}
                placeholder="ค้นหารหัสสินค้า..."
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              />
            </div>
            <div className="lg:col-span-2">
              <input
                type="text"
                value={nameFilter}
                onChange={(e) => {
                  setNameFilter(e.target.value);
                  setPage(1);
                }}
                placeholder="ค้นหาชื่อสินค้า..."
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              />
            </div>
            <div className="lg:col-span-2">
              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setTypeFilter('');
                  setSubtypeFilter('');
                }}
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              >
                <option value="">หมวด</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
            <div className="lg:col-span-2">
              <select
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setSubtypeFilter('');
                }}
                aria-label="ประเภท"
                title="ประเภท"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              >
                <option value="">ประเภท</option>
                {availableFilterTypes.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
            </div>
            <div className="lg:col-span-2">
              <select
                value={subtypeFilter}
                onChange={(e) => setSubtypeFilter(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              >
                <option value="">ประเภทย่อย</option>
                {availableFilterSubtypes.map((subtype) => (
                  <option key={subtype} value={subtype}>{subtype}</option>
                ))}
              </select>
            </div>
            <div className="lg:col-span-2 flex items-end">
              <button
                onClick={() => {
                  setCodeFilter('');
                  setNameFilter('');
                  setCategoryFilter('');
                  setTypeFilter('');
                  setSubtypeFilter('');
                  setPage(1);
                  setSortBy('code');
                  setSortOrder('asc');
                }}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50"
              >
                ล้าง
              </button>
            </div>
          </div>
        </div>
        
        {/* Summary Section */}
        <div className="px-4 py-3 bg-gray-50 border-b border-gray-200">
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-medium text-gray-900">สรุปข้อมูล</h3>
              <div className="flex items-center space-x-6">
                <div className="text-sm">
                  <span className="text-gray-500">จำนวนทั้งสิ้น: </span>
                  <span className="font-semibold text-gray-900">{(products || []).length.toLocaleString()} รายการ</span>
                </div>
              </div>
            </div>
          </div>
      </div>

      {/* Pagination Controls (survey-style) */}
      <div className="mt-4 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="text-sm text-gray-600">
          แสดง {pageStart}-{pageEnd} จาก {totalCount} รายการ
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-600">แสดงต่อหน้า</span>
            <select
              value={pageSize}
              onChange={handlePageSizeChange}
              className="rounded border border-gray-300 px-2 py-1 text-sm"
            >
              {PAGE_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>{size}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => goToPage(page - 1)}
              disabled={page === 1}
              className={`px-3 py-1 rounded border text-sm ${page === 1 ? 'text-gray-400 border-gray-200 cursor-not-allowed' : 'text-gray-700 border-gray-300 hover:bg-gray-100'}`}
            >
              ก่อนหน้า
            </button>
            <span className="text-sm text-gray-700">
              หน้า {page} / {totalPages}
            </span>
            <button
              onClick={() => goToPage(page + 1)}
              disabled={page >= totalPages}
              className={`px-3 py-1 rounded border text-sm ${page >= totalPages ? 'text-gray-400 border-gray-200 cursor-not-allowed' : 'text-gray-700 border-gray-300 hover:bg-gray-100'}`}
            >
              ถัดไป
            </button>
          </div>
        </div>
      </div>

      <div className="bg-white shadow-md rounded-lg overflow-hidden">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th onClick={() => handleSort('code')} className={`${getHeaderClass('code')} w-28`}>
                รหัสสินค้า {getSortIcon('code')}
              </th>
              <th onClick={() => handleSort('name')} className={`${getHeaderClass('name')} min-w-[280px] w-2/5`}>
                ชื่อสินค้า {getSortIcon('name')}
              </th>
              <th onClick={() => handleSort('unit')} className={`${getHeaderClass('unit')} w-24`}>
                หน่วยนับ {getSortIcon('unit')}
              </th>
              <th onClick={() => handleSort('cost_price')} className={`${getHeaderClass('cost_price')} w-28`}>
                ราคาทุนต่อหน่วย {getSortIcon('cost_price')}
              </th>
              <th onClick={() => handleSort('sell_price')} className={`${getHeaderClass('sell_price')} w-28`}>
                ราคาขายต่อหน่วย {getSortIcon('sell_price')}
              </th>
              <th className="px-3 py-3 text-left text-[10px] font-medium text-gray-500 uppercase tracking-wider w-24">
                สถานะ
              </th>
              <th className="px-3 py-3 text-left text-[10px] font-medium text-gray-500 uppercase tracking-wider w-28">
                ใน/นอกแผน
              </th>
              <th className="px-3 py-3 text-left text-[10px] font-medium text-gray-500 uppercase tracking-wider w-52">
                หน่วยงานจัดซื้อ
              </th>
              <th className="px-3 py-3 text-left text-[10px] font-medium text-gray-500 uppercase tracking-wider w-40">
                Action
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {(products || []).map((product) => (
              <tr key={product.id}>
                <td className="px-3 py-4 whitespace-nowrap text-sm font-medium text-gray-900 w-28">
                  {editingId === product.id ? (
                    <input
                      type="text"
                      value={editData.code}
                      onChange={(e) => setEditData((prev) => ({ ...prev, code: e.target.value }))}
                      className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                    />
                  ) : (
                    product.code
                  )}
                </td>
                <td className="px-3 py-4 text-sm text-gray-900 break-words min-w-[280px]">
                  {editingId === product.id ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={editData.name}
                        onChange={(e) => setEditData((prev) => ({ ...prev, name: e.target.value }))}
                        className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                      />
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                        <select
                          value={editData.category}
                          onChange={(e) => setEditData((prev) => ({ ...prev, category: e.target.value, type: '', subtype: '' }))}
                          className="w-full rounded border border-gray-300 px-2 py-1 text-[11px]"
                        >
                          <option value="">เลือกหมวดหมู่</option>
                          {categories.map((category) => (
                            <option key={category} value={category}>{category}</option>
                          ))}
                        </select>
                        <select
                          value={editData.type}
                          onChange={(e) => setEditData((prev) => ({ ...prev, type: e.target.value, subtype: '' }))}
                          className="w-full rounded border border-gray-300 px-2 py-1 text-[11px]"
                        >
                          <option value="">เลือกประเภท</option>
                          {Array.from(new Set(categoryOptions.filter((option) => option.category === editData.category).map((option) => option.type).filter(Boolean))).map((type) => (
                            <option key={type} value={type}>{type}</option>
                          ))}
                        </select>
                        <select
                          value={editData.subtype}
                          onChange={(e) => setEditData((prev) => ({ ...prev, subtype: e.target.value }))}
                          className="w-full rounded border border-gray-300 px-2 py-1 text-[11px]"
                        >
                          <option value="">เลือกชนิดย่อย</option>
                          {Array.from(new Set(categoryOptions.filter((option) => {
                            const categoryMatched = editData.category ? option.category === editData.category : true;
                            return categoryMatched && option.type === editData.type;
                          }).map((option) => option.subtype).filter(Boolean))).map((subtype) => (
                            <option key={subtype} value={subtype || ''}>{subtype}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="font-medium text-gray-900 break-words">{product.name}</div>
                      <div className="mt-1 text-[11px] text-emerald-600/80">
                        {[product.category || '-', product.type || '-', product.subtype || '-']
                          .filter((value, index, arr) => !(value === '-' && arr.every(v => v === '-')))
                          .join(' · ')}
                      </div>
                    </>
                  )}
                </td>
                <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 w-24">
                  {editingId === product.id ? (
                    <input
                      list="product-units"
                      type="text"
                      value={editData.unit}
                      onChange={(e) => setEditData((prev) => ({ ...prev, unit: e.target.value }))}
                      className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                    />
                  ) : (
                    product.unit || '-'
                  )}
                </td>
                <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 w-28">
                  {editingId === product.id ? (
                    <input
                      type="number"
                      step="0.01"
                      value={editData.cost_price ?? ''}
                      onChange={(e) => setEditData((prev) => ({ ...prev, cost_price: e.target.value ? parseFloat(e.target.value) : undefined }))}
                      className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                    />
                  ) : (
                    product.cost_price ? formatBaht(product.cost_price) : '-'
                  )}
                </td>
                <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 w-28">
                  {editingId === product.id ? (
                    <input
                      type="number"
                      step="0.01"
                      value={editData.sell_price ?? ''}
                      onChange={(e) => setEditData((prev) => ({ ...prev, sell_price: e.target.value ? parseFloat(e.target.value) : undefined }))}
                      className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                    />
                  ) : (
                    product.sell_price ? formatBaht(product.sell_price) : '-'
                  )}
                </td>
                <td className="px-3 py-4 whitespace-nowrap w-24">
                  {editingId === product.id ? (
                    <label className="inline-flex items-center gap-2 text-xs text-gray-700">
                      <input
                        type="checkbox"
                        checked={editData.is_active}
                        onChange={(e) => setEditData((prev) => ({ ...prev, is_active: e.target.checked }))}
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      {editData.is_active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}
                    </label>
                  ) : (
                    <span className={`px-2 inline-flex text-[10px] leading-4 font-semibold rounded-full ${
                      product.is_active ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                    }`}>
                      {product.is_active ? (
                        <Check className="h-4 w-4" />
                      ) : (
                        <X className="h-4 w-4" />
                      )}
                    </span>
                  )}
                </td>
                <td className="px-3 py-4 whitespace-nowrap w-28">
                  <div className="flex flex-col items-start gap-1">
                    {product.allow_in_plan !== false && (
                      <span className="inline-flex rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700">ในแผน</span>
                    )}
                    {product.allow_out_of_plan !== false && (
                      <span className="inline-flex rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-medium text-red-700">นอกแผน</span>
                    )}
                  </div>
                </td>
                <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 w-52">
                  {editingId === product.id ? (
                    <select
                      value={editData.purchase_department_id ?? ''}
                      onChange={(e) => setEditData((prev) => ({ ...prev, purchase_department_id: e.target.value ? parseInt(e.target.value, 10) : undefined }))}
                      className="w-full rounded border border-gray-300 px-2 py-1 text-sm"
                    >
                      <option value="">เลือกหน่วยงานจัดซื้อ</option>
                      {departmentOptions.map((department) => (
                        <option key={department.id} value={department.id}>
                          {department.department_code ? `${department.department_code} - ` : ''}{department.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    getDepartmentLabel(product.purchase_department_id)
                  )}
                </td>
                <td className="px-3 py-4 whitespace-nowrap text-xs font-medium w-40">
                  {editingId === product.id ? (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => saveInlineEdit(product.id)}
                        disabled={!canEdit}
                        className="text-green-600 hover:text-green-800 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                        title="บันทึก"
                      >
                        <Check className="h-5 w-5" />
                      </button>
                      <button
                        onClick={cancelInlineEdit}
                        className="text-gray-600 hover:text-gray-800 cursor-pointer"
                        title="ยกเลิก"
                      >
                        <X className="h-5 w-5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => startInlineEdit(product)}
                        disabled={!canEdit}
                        className="text-indigo-600 hover:text-indigo-900 mr-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                        title="แก้ไขในตาราง"
                      >
                        <Pencil className="h-5 w-5" />
                      </button>
                      <button
                        onClick={() => handleEdit(product)}
                        disabled={!canEdit}
                        className="text-sky-600 hover:text-sky-900 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                        title="แก้ไขแบบฟอร์ม"
                      >
                        <FilePenLine className="h-5 w-5" />
                      </button>
                      <button
                        onClick={() => handleDelete(product.id)}
                        disabled={!canDelete}
                        className="text-red-600 hover:text-red-900 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                        title="ลบ"
                      >
                        <Trash2 className="h-5 w-5" />
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(products || []).length === 0 && (
        <div className="text-center py-8">
          <p className="text-gray-500 text-lg">ไม่มีข้อมูลสินค้า</p>
          <button
            onClick={() => setShowForm(true)}
            disabled={!canCreate}
            className="mt-4 bg-blue-500 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded disabled:cursor-not-allowed disabled:opacity-40"
          >
            เพิ่มสินค้าใหม่
          </button>
        </div>
      )}
    </div>
  );
}

export default function ProductsPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-50" />}>
      <ProductsPageContent />
    </Suspense>
  );
}
