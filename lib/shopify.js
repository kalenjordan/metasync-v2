import { createAdminApiClient } from '@shopify/admin-api-client';
import chalk from 'chalk';
import { 
  GET_PRODUCTS, 
  GET_PRODUCT_BY_HANDLE,
  GET_PRODUCT_BY_ID 
} from './graphql/productQueries.js';
import { 
  PRODUCT_SET,
  UPDATE_PRODUCT,
  UPDATE_PRODUCT_VARIANTS
} from './graphql/productMutations.js';

class ShopifyAPIError extends Error {
  constructor(message, errors, response) {
    super(message);
    this.name = 'ShopifyAPIError';
    this.errors = errors;
    this.response = response;
  }
}

function formatGraphQLErrors(errors) {
  if (!errors) return 'No error details available';
  
  if (!Array.isArray(errors)) {
    // Handle case where errors might be wrapped in graphQLErrors
    if (errors.graphQLErrors && Array.isArray(errors.graphQLErrors)) {
      errors = errors.graphQLErrors;
    } else {
      return JSON.stringify(errors);
    }
  }
  
  return errors.map(error => {
    let message = error.message;
    if (error.path) {
      message += ` (at ${error.path.join('.')})`;
    }
    if (error.extensions?.code) {
      message += ` [${error.extensions.code}]`;
    }
    return message;
  }).join('\n');
}

function handleGraphQLResponse(response, operation) {
  if (response.errors) {
    const formattedErrors = formatGraphQLErrors(response.errors);
    throw new ShopifyAPIError(
      `GraphQL ${operation} failed:\n${formattedErrors}`,
      response.errors,
      response
    );
  }
  
  if (response.data && typeof response.data === 'object') {
    // Check for user errors in mutations
    const mutationResult = Object.values(response.data)[0];
    if (mutationResult?.userErrors?.length > 0) {
      const userErrors = mutationResult.userErrors.map(e => 
        `${e.message}${e.field ? ` (field: ${e.field.join('.')})` : ''}`
      ).join('\n');
      
      throw new ShopifyAPIError(
        `${operation} validation errors:\n${userErrors}`,
        mutationResult.userErrors,
        response
      );
    }
  }
  
  return response;
}

export function createShopifyClient(shop) {
  const baseClient = createAdminApiClient({
    storeDomain: shop.domain,
    accessToken: shop.accessToken,
    apiVersion: '2024-10'
  });
  
  // Wrap the request method with error handling
  const client = {
    ...baseClient,
    request: async (query, options = {}) => {
      try {
        const response = await baseClient.request(query, options);
        const operation = query.match(/(?:query|mutation)\s+(\w+)/)?.[1] || 'operation';
        return handleGraphQLResponse(response, operation);
      } catch (error) {
        if (error instanceof ShopifyAPIError) {
          throw error;
        }
        // Handle network or other errors
        throw new ShopifyAPIError(
          `Request failed: ${error.message}`,
          null,
          error
        );
      }
    },
    // Expose the raw base client for operations that need to bypass error handling
    _baseClient: baseClient,
    shopDomain: shop.domain
  };
  
  return client;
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
  return response.data.products;
}

export async function findProductByHandle(client, handle) {
  const response = await client.request(GET_PRODUCT_BY_HANDLE, {
    variables: { handle }
  });
  return response.data.productByHandle;
}

export async function findProductById(client, id) {
  const response = await client.request(GET_PRODUCT_BY_ID, {
    variables: { id }
  });
  return response.data.product;
}

export async function createProduct(client, productData) {
  const input = {
    title: productData.title,
    handle: productData.handle,
    descriptionHtml: productData.descriptionHtml,
    vendor: productData.vendor,
    productType: productData.productType,
    tags: productData.tags,
    status: productData.status || 'ACTIVE',
    seo: productData.seo
  };

  // Convert options format for productOptions field
  if (productData.options && productData.options.length > 0) {
    input.productOptions = productData.options.map(opt => ({
      name: opt.name,
      position: opt.position,
      values: opt.values.map(v => ({ name: v }))
    }));
  }

  // Convert variants for ProductSetInput
  if (productData.variants && productData.variants.length > 0) {
    input.variants = productData.variants.map(v => ({
      sku: v.sku,
      barcode: v.barcode,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      inventoryPolicy: 'DENY', // Default inventory policy
      // Use the mapped location ID if available, otherwise no inventory
      inventoryQuantities: v.mappedLocationId && v.inventoryQuantity ? [{
        locationId: v.mappedLocationId,
        name: "available",
        quantity: v.inventoryQuantity
      }] : [],
      taxable: v.taxable,
      position: v.position,
      optionValues: v.selectedOptions?.map(o => ({ 
        optionName: o.name,
        name: o.value 
      })) || []
    }));
  }

  // Add images as files
  if (productData.images?.length > 0) {
    input.files = productData.images.map(img => ({
      originalSource: img.originalSrc,
      alt: img.altText,
      contentType: 'IMAGE'
    }));
  }

  const response = await client.request(PRODUCT_SET, { 
    variables: { input } 
  });
  
  return response.data.productSet.product;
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
  return response.data.productVariantsBulkUpdate.productVariants;
}