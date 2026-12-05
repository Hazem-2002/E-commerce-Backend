const AddressModel = require("../models/address.model");
const UserModel = require("../models/users.model");

const ApiError = require("../utils/apiError");
const ApiFeatures = require("../utils/apiFeatures");

const getAddressesService = async (query, userId) => {
  const existingUser = await UserModel.exists({ _id: userId });
  if (!existingUser) {
    throw new ApiError(404, "User not found. Please check the provided ID.");
  }

  const apiFeatures = new ApiFeatures(AddressModel.find(), query);

  apiFeatures
    .filter({ user: userId })
    .paginate(await AddressModel.countDocuments(apiFeatures.filters))
    .sort()
    .limitFields()
    .populate([{ path: "user", select: "name email role" }]);

  const { totalResults, totalPages } = apiFeatures.paginatedResults;

  // Check if the requested page number is valid
  if (apiFeatures.page > totalPages && totalResults > 0) {
    throw new ApiError(
      400,
      "Invalid page number. The requested page exceeds the total number of pages.",
    );
  }

  const addresses = await apiFeatures.query;

  return {
    addresses,
    paginatedResults: apiFeatures.paginatedResults,
  };
};

const addNewAddressService = async (addressData) => {
  const { user: userId, isDefault, ...otherData } = addressData;

  const session = await AddressModel.startSession();

  try {
    // Validate user
    if (!userId) {
      throw new ApiError(400, "User ID is required to add a new address.");
    }

    const existingUser = await UserModel.exists({ _id: userId });

    if (!existingUser) {
      throw new ApiError(404, "User not found. Please check the provided ID.");
    }

    await session.withTransaction(async () => {
      // Check for duplicate title for the same user
      const duplicateTitle = await AddressModel.exists({
        title: addressData.title,
        user: userId,
      }).session(session);

      if (duplicateTitle) {
        throw new ApiError(
          400,
          "An address with this title already exists for this user.",
        );
      }

      // Check if user already has a default address
      const existingDefault = await AddressModel.exists({
        user: userId,
        isDefault: true,
      }).session(session);

      // First address or explicitly selected as default
      const shouldBeDefault = !existingDefault || isDefault === true;

      if (shouldBeDefault && existingDefault) {
        // Remove default from existing addresses
        await AddressModel.updateMany(
          { user: userId, isDefault: true },
          { $set: { isDefault: false } },
          { session },
        );
      }

      // Create new address
      const address = new AddressModel({
        ...otherData,
        user: userId,
        isDefault: shouldBeDefault,
      });

      await address.save({ session });
    });

    // Return all updated addresses
    return await AddressModel.find({ user: userId }).populate([
      { path: "user", select: "name email role" },
    ]);
  } finally {
    await session.endSession();
  }
};

const updateAddressService = async (addressId, addressData) => {
  const session = await AddressModel.startSession();

  let userId;

  try {
    await session.withTransaction(async () => {
      const address = await AddressModel.findById(addressId).session(session);

      if (!address) {
        throw new ApiError(
          404,
          "Address not found. Please check the provided ID.",
        );
      }

      userId = address.user;

      const hasIsDefault = Object.hasOwn(addressData, "isDefault");

      // Check for duplicate title for the same user
      if (
        addressData.title &&
        (await AddressModel.exists({
          title: addressData.title,
          _id: { $ne: addressId },
          user: userId,
        }).session(session))
      ) {
        throw new ApiError(
          400,
          "An address with this title already exists for this user.",
        );
      }

      // Update address data
      const { isDefault: requestedIsDefault, ...otherData } = addressData;

      Object.assign(address, otherData);

      // Handle default address
      if (hasIsDefault && requestedIsDefault) {
        // Make this address the only default
        await AddressModel.updateMany(
          {
            user: userId,
            _id: { $ne: addressId },
            isDefault: true,
          },
          { $set: { isDefault: false } },
          { session },
        );

        address.isDefault = true;
      } else if (hasIsDefault && !requestedIsDefault && address.isDefault) {
        // Remove default from current address
        await AddressModel.updateMany(
          {
            user: userId,
            _id: { $ne: addressId },
            isDefault: true,
          },
          { $set: { isDefault: false } },
          { session },
        );

        // Assign default to another address
        const nextDefault = await AddressModel.findOneAndUpdate(
          {
            user: userId,
            _id: { $ne: addressId },
          },
          { $set: { isDefault: true } },
          { new: true, session, sort: { _id: -1 } },
        );

        // Keep current address as default if it's the only one
        address.isDefault = !nextDefault;
      } else {
        // Ensure a default address always exists
        const existingDefault = await AddressModel.exists({
          user: userId,
          _id: { $ne: addressId },
          isDefault: true,
        }).session(session);

        if (!existingDefault) {
          address.isDefault = true;
        }
      }

      await address.save({ session });
    });

    // Return all updated addresses
    return await AddressModel.find({ user: userId })
      .populate([{ path: "user", select: "name email role" }])
      .sort({ _id: -1 });
  } finally {
    await session.endSession();
  }
};

const deleteAddressService = async (addressId) => {
  const session = await AddressModel.startSession();

  let userId;

  try {
    await session.withTransaction(async () => {
      const address = await AddressModel.findById(addressId).session(session);

      if (!address) {
        throw new ApiError(
          404,
          "Address not found. Please check the provided ID.",
        );
      }

      userId = address.user;

      const wasDefault = address.isDefault;

      // Delete address
      await address.deleteOne({ session });

      // Assign default to another address if deleted address was default
      if (wasDefault) {
        const nextDefault = await AddressModel.findOneAndUpdate(
          { user: userId },
          { $set: { isDefault: true } },
          {
            sort: { createdAt: -1 },
            new: true,
            session,
          },
        );

        // No addresses left
        if (!nextDefault) {
          return;
        }
      }
    });

    // Return all remaining addresses
    return await AddressModel.find({ user: userId }).populate([
      { path: "user", select: "name email role" },
    ]);
  } finally {
    await session.endSession();
  }
};

module.exports = {
  getAddressesService,
  addNewAddressService,
  updateAddressService,
  deleteAddressService,
};
