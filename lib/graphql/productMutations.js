export const PRODUCT_SET = `
  mutation ProductSet($input: ProductSetInput!) {
    productSet(input: $input) {
      product {
        id
        title
        handle
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export function generateBatchProductSetMutation(count) {
  const mutations = Array.from({length: count}, (_, i) => `
    product${i}: productSet(input: $input${i}) {
      product {
        id
        title
        handle
        variants(first: 100) {
          edges {
            node {
              id
              sku
            }
          }
        }
      }
      userErrors {
        field
        message
      }
    }`).join('');
  
  const variables = Array.from({length: count}, (_, i) => `$input${i}: ProductSetInput!`).join(', ');
  
  return `
    mutation ProductSetBatch(${variables}) {
      ${mutations}
    }
  `;
}

export const UPDATE_PRODUCT = `
  mutation UpdateProduct($product: ProductUpdateInput!) {
    productUpdate(product: $product) {
      product {
        id
        title
        handle
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const UPDATE_PRODUCT_VARIANTS = `
  mutation UpdateProductVariants($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      product {
        id
      }
      productVariants {
        id
        sku
      }
      userErrors {
        field
        message
      }
    }
  }
`;