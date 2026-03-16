var express = require('express')
var router = express.Router()
let mongoose = require('mongoose')
let { checkLogin } = require('../utils/authHandler')
let reservationModel = require('../schemas/reservations')
let cartModel = require('../schemas/carts')
let inventoryModel = require('../schemas/inventories')

let RESERVATION_EXPIRED_MS = 30 * 60 * 1000

function buildError(message, status) {
    let error = new Error(message)
    error.status = status
    return error
}

function getRequestItems(body) {
    if (!body) {
        return []
    }
    if (Array.isArray(body)) {
        return body
    }
    if (Array.isArray(body.items)) {
        return body.items
    }
    if (Array.isArray(body.products)) {
        return body.products
    }
    return []
}

function normalizeReservationItems(items) {
    if (!Array.isArray(items) || items.length == 0) {
        throw buildError('danh sach san pham khong hop le', 400)
    }

    let mergedItems = new Map()

    for (let item of items) {
        let product = item && item.product ? String(item.product) : ''
        let quantity = Number(item && item.quantity)

        if (!mongoose.Types.ObjectId.isValid(product) || !Number.isInteger(quantity) || quantity <= 0) {
            throw buildError('danh sach san pham khong hop le', 400)
        }

        if (mergedItems.has(product)) {
            mergedItems.get(product).quantity += quantity
        } else {
            mergedItems.set(product, {
                product: product,
                quantity: quantity
            })
        }
    }

    return Array.from(mergedItems.values())
}

async function createReservation(userId, rawItems, session) {
    let items = normalizeReservationItems(rawItems)
    let productIds = items.map(function (item) {
        return item.product
    })

    let inventories = await inventoryModel
        .find({
            product: {
                $in: productIds
            }
        })
        .populate('product')
        .session(session)

    if (inventories.length != productIds.length) {
        throw buildError('co san pham khong ton tai', 404)
    }

    let inventoryMap = new Map()
    for (let inventory of inventories) {
        if (!inventory.product || inventory.product.isDeleted) {
            throw buildError('co san pham khong ton tai', 404)
        }
        inventoryMap.set(String(inventory.product._id), inventory)
    }

    let reservationItems = []
    let amount = 0

    for (let item of items) {
        let inventory = inventoryMap.get(item.product)
        if (!inventory) {
            throw buildError('co san pham khong ton tai', 404)
        }

        let available = inventory.stock - inventory.reserved
        if (available < item.quantity) {
            throw buildError(inventory.product.title + ' khong du so luong', 400)
        }

        let subtotal = inventory.product.price * item.quantity
        inventory.reserved += item.quantity
        await inventory.save({ session })

        reservationItems.push({
            product: inventory.product._id,
            quantity: item.quantity,
            title: inventory.product.title,
            price: inventory.product.price,
            subtotal: subtotal
        })
        amount += subtotal
    }

    let reservation = new reservationModel({
        user: userId,
        items: reservationItems,
        amount: amount,
        expiredIn: new Date(Date.now() + RESERVATION_EXPIRED_MS)
    })

    reservation = await reservation.save({ session })
    await reservation.populate('items.product')
    return reservation
}

async function getReservationById(id, userId) {
    return await reservationModel
        .findOne({
            _id: id,
            user: userId
        })
        .populate('items.product')
}

async function releaseReservedItems(items) {
    for (let item of items) {
        let inventory = await inventoryModel.findOne({
            product: item.product
        })

        if (!inventory) {
            continue
        }

        inventory.reserved = Math.max(0, inventory.reserved - item.quantity)
        await inventory.save()
    }
}

router.get('/', checkLogin, async function (req, res, next) {
    let reservations = await reservationModel
        .find({
            user: req.userId
        })
        .populate('items.product')
        .sort({ _id: -1 })

    res.send(reservations)
})

router.get('/:id', checkLogin, async function (req, res, next) {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        res.status(404).send({
            message: 'id not found'
        })
        return
    }

    try {
        let reservation = await getReservationById(req.params.id, req.userId)

        if (!reservation) {
            res.status(404).send({
                message: 'id not found'
            })
            return
        }

        res.send(reservation)
    } catch (error) {
        res.status(404).send({
            message: 'id not found'
        })
    }
})

router.post('/reserveACart', checkLogin, async function (req, res, next) {
    let session = await mongoose.startSession()
    session.startTransaction()

    try {
        let currentCart = await cartModel
            .findOne({
                user: req.userId
            })
            .session(session)

        if (!currentCart || currentCart.cartItems.length == 0) {
            throw buildError('gio hang dang trong', 400)
        }

        let reservation = await createReservation(req.userId, currentCart.cartItems, session)

        await session.commitTransaction()
        session.endSession()
        res.send(reservation)
    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction()
        }
        session.endSession()
        res.status(error.status || 400).send({
            message: error.message
        })
    }
})

router.post('/reserveItems', checkLogin, async function (req, res, next) {
    let session = await mongoose.startSession()
    session.startTransaction()

    try {
        let reservation = await createReservation(req.userId, getRequestItems(req.body), session)

        await session.commitTransaction()
        session.endSession()
        res.send(reservation)
    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction()
        }
        session.endSession()
        res.status(error.status || 400).send({
            message: error.message
        })
    }
})

router.post('/cancelReserve/:id', checkLogin, async function (req, res, next) {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        res.status(404).send({
            message: 'id not found'
        })
        return
    }

    try {
        let reservation = await reservationModel
            .findOne({
                _id: req.params.id,
                user: req.userId
            })
            .populate('items.product')

        if (!reservation) {
            res.status(404).send({
                message: 'id not found'
            })
            return
        }

        if (reservation.status == 'cancelled') {
            res.status(400).send({
                message: 'reservation da bi huy'
            })
            return
        }

        if (reservation.status == 'paid') {
            res.status(400).send({
                message: 'reservation da thanh toan'
            })
            return
        }

        await releaseReservedItems(reservation.items)
        reservation.status = 'cancelled'
        await reservation.save()

        res.send(reservation)
    } catch (error) {
        res.status(400).send({
            message: error.message
        })
    }
})

module.exports = router
