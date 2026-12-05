// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {SellerStake} from "../src/SellerStake.sol";
import {IBurnableERC20} from "../src/interfaces/IBurnableERC20.sol";
import {MockBurnableToken} from "./mocks/MockBurnableToken.sol";

contract SellerStakeTest is Test {
    event Staked(address indexed seller, uint256 amount, uint256 newStake);
    event WithdrawRequested(address indexed seller, uint256 amount, uint64 readyAt);
    event Withdrawn(address indexed seller, uint256 paid);

    MockBurnableToken token;
    SellerStake ss;
    address gov = address(0x60);
    address seller = address(0x5E11);

    function setUp() public {
        token = new MockBurnableToken();
        ss = new SellerStake(IBurnableERC20(address(token)), gov, 1e6, 3 days, 1 days, 5, 2000);
        token.mint(seller, 100e6);
        vm.prank(seller);
        token.approve(address(ss), type(uint256).max);
    }

    function _stake(uint256 a) internal { vm.prank(seller); ss.stake(a); }

    function test_constructorBounds() public {
        IBurnableERC20 t = IBurnableERC20(address(token));
        vm.expectRevert(SellerStake.BadParams.selector);
        new SellerStake(t, gov, 1e6, 3 days, 1 days, 5, 10_001);
        vm.expectRevert(SellerStake.BadParams.selector);
        new SellerStake(t, gov, 1e6, 3 days, 1 days, 0, 2000);
        vm.expectRevert(SellerStake.BadParams.selector);
        new SellerStake(t, gov, 1e6, 0, 1 days, 5, 2000);
    }

    function test_stake() public {
        vm.expectEmit(true, false, false, true);
        emit Staked(seller, 50e6, 50e6);
        _stake(50e6);
        assertEq(ss.stakeOf(seller), 50e6);
        assertEq(token.balanceOf(address(ss)), 50e6);
        assertEq(token.balanceOf(seller), 50e6);
        vm.prank(seller);
        vm.expectRevert(SellerStake.ZeroAmount.selector);
        ss.stake(0);
    }

    function test_requestWithdraw_exceedsStake() public {
        _stake(50e6);
        vm.prank(seller);
        vm.expectRevert(SellerStake.ExceedsStake.selector);
        ss.requestWithdraw(50e6 + 1);
    }

    function test_requestWithdraw_zero() public {
        _stake(50e6);
        vm.prank(seller);
        vm.expectRevert(SellerStake.ZeroAmount.selector);
        ss.requestWithdraw(0);
    }

    function test_requestWithdraw_overwrites() public {
        _stake(50e6);
        vm.startPrank(seller);
        ss.requestWithdraw(10e6);
        vm.warp(block.timestamp + 5);
        uint64 readyAt = uint64(block.timestamp + 1 days);
        vm.expectEmit(true, false, false, true);
        emit WithdrawRequested(seller, 20e6, readyAt);
        ss.requestWithdraw(20e6);
        vm.stopPrank();
        (uint256 amt, uint64 r) = ss.withdrawRequestOf(seller);
        assertEq(amt, 20e6);
        assertEq(r, readyAt);
    }

    function test_withdraw_beforeReady() public {
        _stake(50e6);
        vm.startPrank(seller);
        ss.requestWithdraw(20e6);
        (, uint64 readyAt) = ss.withdrawRequestOf(seller);
        vm.warp(readyAt - 1);
        vm.expectRevert(abi.encodeWithSelector(SellerStake.WithdrawNotReady.selector, readyAt));
        ss.withdraw();
    }

    function test_withdraw_afterDelay() public {
        _stake(50e6);
        vm.prank(seller);
        ss.requestWithdraw(20e6);
        vm.warp(block.timestamp + 1 days);
        vm.expectEmit(true, false, false, true);
        emit Withdrawn(seller, 20e6);
        vm.prank(seller);
        ss.withdraw();
        assertEq(token.balanceOf(seller), 70e6);
        assertEq(ss.stakeOf(seller), 30e6);
        (uint256 amt, uint64 r) = ss.withdrawRequestOf(seller);
        assertEq(amt, 0);
        assertEq(r, 0);
    }

    function test_withdraw_noRequest() public {
        vm.prank(seller);
        vm.expectRevert(SellerStake.NoWithdrawRequest.selector);
        ss.withdraw();
    }

    function test_withdraw_paysMinOfRequestAndStake() public {
        _stake(50e6);
        vm.prank(seller);
        ss.requestWithdraw(40e6);
        // Task 9 adds the real path (slash); simulate stake reduction. stakeOf is slot 1 (after governance in slot 0).
        bytes32 slot = keccak256(abi.encode(seller, uint256(1)));
        vm.store(address(ss), slot, bytes32(uint256(15e6)));
        assertEq(ss.stakeOf(seller), 15e6);
        vm.warp(block.timestamp + 1 days);
        vm.prank(seller);
        ss.withdraw();
        assertEq(token.balanceOf(seller), 50e6 + 15e6);
        assertEq(ss.stakeOf(seller), 0);
    }
}
