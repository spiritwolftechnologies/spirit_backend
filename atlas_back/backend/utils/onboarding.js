const { AppError } = require("./appError");

const OPTIONS = {
  // Values emitted by the current UI plus aliases used in older saved clients.
  stage: ["Idea", "Early", "Early-stage", "Growing", "Established", "Scaling"],
  customerTypes: ["B2B Enterprise", "B2B Mid-Market", "B2C / Consumer", "B2C", "B2B2C", "SMB", "Government"],
  geographicMarkets: ["North America", "Europe / UK", "Europe", "APAC", "Asia-Pacific", "India", "Global"],
  salesMotion: ["Product-Led (PLG)", "Self-serve", "Sales-Assisted", "Enterprise Sales", "Channel / Partner", "Hybrid"],
  pricingModel: ["Subscription / SaaS", "Usage-based", "Per-Seat", "Fixed Tier", "One-time", "Freemium", "Services", "Hybrid"],
  competitiveMoats: [
    "Proprietary IP",
    "Switching Cost",
    "Data Network Effects",
    "Network Effects",
    "Speed to Deployment",
    "Brand",
    "Data Advantage",
  ],
  quarterlyGoals: [
    "Increase Conversion / Win Rate",
    "Scale Enterprise Outbound",
    "Reduce Churn",
    "Refine Pricing Tier",
    "Grow Revenue",
    "Expand Market",
    "Improve Product",
  ],
  biggestObstacle: [
    "Unclear ICP Definition",
    "Resource Constraints",
    "Long Sales Cycles",
    "Product Differentiation",
    "Customer Acquisition",
    "Retention / Churn",
    "Pricing",
    "Competition",
    "Product-Market Fit",
    "Operational Scale",
  ],
  planningHorizon: ["1-3 Months", "3 Months", "6 Months", "12 Months", "12+ Months"],
};

function requiredText(value, field, maxLength, minLength = 1) {
  if (
    typeof value !== "string" ||
    value.trim().length < minLength ||
    value.trim().length > maxLength
  ) {
    throw new AppError(400, `${field} must be between ${minLength} and ${maxLength} characters.`);
  }
  return value.trim();
}

function optionalText(value, field, maxLength) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > maxLength) {
    throw new AppError(400, `${field} must be ${maxLength} characters or fewer.`);
  }
  return value.trim();
}

function selectedOption(value, field, options) {
  if (!options.includes(value)) {
    throw new AppError(400, `${field} must be one of: ${options.join(", ")}.`);
  }
  return value;
}

function selectedOptions(value, field, options, { required = true, max = options.length } = {}) {
  if (!Array.isArray(value) || value.length > max || (required && value.length === 0)) {
    throw new AppError(400, `${field} must be an array${required ? " with at least one selection" : ""}.`);
  }
  const selections = value.map((item) => selectedOption(item, field, options));
  if (new Set(selections).size !== selections.length) {
    throw new AppError(400, `${field} must not contain duplicate selections.`);
  }
  return selections;
}

function validateStep(step, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(400, "Step data must be a JSON object.");
  }

  switch (step) {
    case 1:
      return {
        businessName: requiredText(value.businessName, "Business name", 120),
        industry: requiredText(value.industry, "Industry", 100),
        businessModel: optionalText(value.businessModel, "Business model", 100),
        products: optionalText(value.products, "Products or services", 500),
        stage: selectedOption(value.stage, "Stage", OPTIONS.stage),
        description: optionalText(value.description, "Description", 1000),
      };
    case 2:
      return {
        targetCustomerProfile: requiredText(value.targetCustomerProfile, "Target customer profile", 250),
        customerTypes: selectedOptions(value.customerTypes, "Customer types", OPTIONS.customerTypes),
        geographicMarkets: selectedOptions(value.geographicMarkets, "Geographic markets", OPTIONS.geographicMarkets),
        averageDealSize: optionalText(value.averageDealSize, "Average deal size", 50),
        salesMotion: value.salesMotion === undefined || value.salesMotion === ""
          ? ""
          : selectedOption(value.salesMotion, "Sales motion", OPTIONS.salesMotion),
      };
    case 3:
      if (!Array.isArray(value.competitors) || value.competitors.length > 20) {
        throw new AppError(400, "Competitors must be an array with no more than 20 entries.");
      }
      return {
        competitors: value.competitors.map((competitor) =>
          requiredText(competitor, "Competitor name", 100),
        ),
        pricingModel: selectedOption(value.pricingModel, "Pricing model", OPTIONS.pricingModel),
        competitiveMoats: value.competitiveMoats === undefined
          ? []
          : selectedOptions(value.competitiveMoats, "Competitive moats", OPTIONS.competitiveMoats, { required: false }),
        pricingFriction: optionalText(value.pricingFriction, "Pricing friction", 250),
      };
    case 4:
      return {
        quarterlyGoals: selectedOptions(value.quarterlyGoals, "Quarterly goals", OPTIONS.quarterlyGoals),
        biggestObstacle: selectedOption(value.biggestObstacle, "Biggest obstacle", OPTIONS.biggestObstacle),
        businessInquiry: optionalText(value.businessInquiry, "Business inquiry", 500),
        planningHorizon: selectedOption(value.planningHorizon, "Planning horizon", OPTIONS.planningHorizon),
        monthlyRevenue: optionalText(value.monthlyRevenue, "Monthly revenue", 50),
        monthlyCosts: optionalText(value.monthlyCosts, "Monthly costs", 50),
      };
    default:
      throw new AppError(400, "Step must be a number from 1 to 4.");
  }
}

function validateOnboarding(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(400, "The onboarding field must be a JSON object containing all onboarding answers.");
  }

  return {
    step1: validateStep(1, value),
    step2: validateStep(2, value),
    step3: validateStep(3, value),
    step4: validateStep(4, value),
  };
}

module.exports = { validateOnboarding, validateStep };
