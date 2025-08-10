import { createAdminApiClient } from '@shopify/admin-api-client';
import { 
  GET_PRODUCTS, 
  GET_PRODUCT_BY_HANDLE,
  GET_PRODUCT_BY_ID 
} from './graphql/productQueries.js';
import { 
  CREATE_PRODUCT, 
  UPDATE_PRODUCT,
  CREATE_PRODUCT_WITH_MEDIA,
  UPDATE_PRODUCT_VARIANTS
} from './graphql/productMutations.js';

export function createShopifyClient(shop) {
  return createAdminApiClient({
    storeDomain: shop.domain,
    accessToken: shop.accessToken,
    apiVersion: '2024-10'
  });
}

export async function fetchProducts(client, { limit, cursor, verbose } = {}) {
  const variables = {
    first: Math.min(limit || 50, 250),
    after: cursor
  };

  if (verbose) {
    console.log('Fetching products with variables:', variables);
  }

  const response = await client.request(GET_PRODUCTS, { variables });
  
  if (response.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(response.errors)}`);
  }

  return response.data.products;
}

export async function findProductByHandle(client, handle) {
  const response = await client.request(GET_PRODUCT_BY_HANDLE, {
    variables: { handle }
  });

  if (response.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(response.errors)}`);
  }

  return response.data.productByHandle;
}

export async function findProductById(client, id) {
  const response = await client.request(GET_PRODUCT_BY_ID, {
    variables: { id }
  });

  if (response.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(response.errors)}`);
  }

  return response.data.product;
}

export async function createProduct(client, productData) {
  const product = {
    title: productData.title,
    handle: productData.handle,
    descriptionHtml: productData.descriptionHtml,
    vendor: productData.vendor,
    productType: productData.productType,
    tags: productData.tags,
    status: productData.status || 'ACTIVE',
    options: productData.options || [],
    seo: productData.seo
  };

  if (productData.variants && productData.variants.length > 0) {
    product.variants = productData.variants.map(v => ({
      sku: v.sku,
      barcode: v.barcode,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      inventoryQuantities: v.inventoryQuantity ? [{
        availableQuantity: v.inventoryQuantity,
        locationId: "gid://shopify/Location/1"
      }] : [],
      weight: v.weight,
      weightUnit: v.weightUnit,
      requiresShipping: v.requiresShipping,
      taxable: v.taxable,
      position: v.position,
      options: v.selectedOptions?.map(o => o.value) || []
    }));
  }

  const mutation = productData.images?.length > 0 ? CREATE_PRODUCT_WITH_MEDIA : CREATE_PRODUCT;
  const variables = { product };
  
  if (productData.images?.length > 0) {
    variables.media = productData.images.map(img => ({
      originalSource: img.originalSrc,
      alt: img.altText,
      mediaContentType: 'IMAGE'
    }));
  }

  const response = await client.request(mutation, { variables });

  if (response.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(response.errors)}`);
  }

  if (response.data.productCreate.userErrors?.length > 0) {
    throw new Error(`User errors: ${JSON.stringify(response.data.productCreate.userErrors)}`);
  }

  return response.data.productCreate.product;
}

export async function updateProduct(client, productId, productData) {
  const product = {
    id: productId,
    title: productData.title,
    handle: productData.handle,
    descriptionHtml: productData.descriptionHtml,
    vendor: productData.vendor,
    productType: productData.productType,
    tags: productData.tags,
    status: productData.status || 'ACTIVE',
    seo: productData.seo
  };

  const response = await client.request(UPDATE_PRODUCT, {
    variables: { product }
  });

  if (response.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(response.errors)}`);
  }

  if (response.data.productUpdate.userErrors?.length > 0) {
    throw new Error(`User errors: ${JSON.stringify(response.data.productUpdate.userErrors)}`);
  }

  return response.data.productUpdate.product;
}

export async function updateProductVariants(client, productId, variants) {
  const response = await client.request(UPDATE_PRODUCT_VARIANTS, {
    variables: { 
      productId,
      variants: variants.map(v => ({
        id: v.id,
        sku: v.sku,
        barcode: v.barcode,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        inventoryQuantities: v.inventoryQuantity ? [{
          availableQuantity: v.inventoryQuantity,
          locationId: "gid://shopify/Location/1"
        }] : []
      }))
    }
  });

  if (response.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(response.errors)}`);
  }

  if (response.data.productVariantsBulkUpdate?.userErrors?.length > 0) {
    throw new Error(`User errors: ${JSON.stringify(response.data.productVariantsBulkUpdate.userErrors)}`);
  }

  return response.data.productVariantsBulkUpdate.productVariants;
}